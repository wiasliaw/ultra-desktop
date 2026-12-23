import type { HostTool, McpGateway, ToolInfo, ToolResult } from '@ultra-desktop/mcp-gateway'
import { z } from 'zod'
import type {
  ArtifactEvent,
  ArtifactListEntry,
  ArtifactToolResult,
  ArtifactView,
  OpenArtifactResult,
  ToolApproval,
  ToolRefView
} from '../shared/artifacts'
import { ARTIFACT_IFRAME_SANDBOX, artifactUrl } from './artifact-document'
import {
  createArtifact,
  deleteArtifact,
  isDeclared,
  listArtifacts,
  readApprovedTools,
  readArtifact,
  toolKey,
  updateArtifact,
  writeApprovedTools,
  type ApprovedTool,
  type ArtifactManifest,
  type ArtifactStore,
  type ToolRef
} from './artifact-store'

export const MAX_HTML_BYTES = 512 * 1024

const ToolRefInput = z.object({ connector: z.string().min(1), tool: z.string().min(1) })
const CreateInput = z.object({
  title: z.string().trim().min(1).max(80),
  html: z.string().min(1),
  tools: z.array(ToolRefInput).default([])
})
const UpdateInput = z.object({
  id: z.string().min(1),
  title: z.string().trim().min(1).max(80).optional(),
  html: z.string().min(1).optional(),
  tools: z.array(ToolRefInput).optional()
})

const TOOL_REF_SCHEMA = {
  type: 'array',
  description:
    'Every connector tool that the artifact calls with ultra.callTool. The user approves this list before the artifact can call anything. A call to a tool that is not in the list is refused.',
  items: {
    type: 'object',
    properties: {
      connector: { type: 'string', description: 'The connector id: the name of the MCP server that provides the tool.' },
      tool: { type: 'string', description: 'The tool name on that connector.' }
    },
    required: ['connector', 'tool'],
    additionalProperties: false
  }
} as const

const HTML_DESCRIPTION = `The body of the artifact: HTML with inline <script> and <style>. It renders in a side panel of the app, about 480px wide, inside a sandbox with no network access: external scripts, stylesheets, images, fonts and fetch are all blocked.

The host already applies a stylesheet that matches the app in light and dark mode. Write plain semantic HTML and it looks native: h1/h2, p, form, label (wrap the input in the label), input, select, textarea, button, table, ul, pre, code, hr. Classes: "card", "row" (horizontal group), "stack", "grow", "muted", "badge", "list" (ul with dividers), "success"; buttons take "secondary", "ghost" or "danger"; set aria-busy="true" on a button while it works. A <p> or <div> with role="status" or role="alert", and <output>, render as message boxes and hide while empty. Links do not navigate. Colours come from CSS variables such as var(--foreground), var(--muted-foreground), var(--border), var(--card), var(--primary). Do not set page backgrounds, fonts or fixed widths.

To read or write data, call: const { data, text } = await ultra.callTool(connector, tool, args). "data" is the structured result or the parsed JSON text, "text" is the text content. It throws an Error when the call fails or the user has not approved the tool. Load data when the page starts, show results and errors on the page, and refresh what the user sees after a write.`

function textResult(text: string, isError = false): ToolResult {
  return { content: [{ type: 'text', text }], isError }
}

function inputError(error: z.ZodError): ToolResult {
  return textResult(`Invalid input: ${error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; ')}`, true)
}

export interface ArtifactService {
  readonly hostTools: readonly HostTool[]
  list(): Promise<readonly ArtifactListEntry[]>
  open(id: string): Promise<OpenArtifactResult>
  /**
   * Approves the tools that the approval screen showed, and no other tool.
   * `version` is the `updatedAt` of the artifact that the screen showed: an
   * answer to an older version approves nothing.
   */
  approve(id: string, version: string, shown: readonly ToolApproval[]): Promise<OpenArtifactResult>
  remove(id: string): Promise<void>
  callTool(id: string, connector: string, tool: string, args: unknown): Promise<ArtifactToolResult>
}

export function createArtifactService(options: {
  readonly store: ArtifactStore
  readonly gateway: McpGateway
  readonly emit: (event: ArtifactEvent) => void
  readonly onAgentChange: (change: { action: 'created' | 'updated'; manifest: ArtifactManifest }) => void
}): ArtifactService {
  const { store, gateway, emit, onAgentChange } = options

  // A click on Allow and a change by the agent both rewrite the approval of an
  // artifact. They run one after the other for each artifact, so neither one
  // decides from a state that the other one is about to replace.
  const queues = new Map<string, Promise<unknown>>()
  function inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
    const run = (queues.get(id) ?? Promise.resolve()).then(work, work)
    const settled = run.catch(() => undefined)
    queues.set(id, settled)
    void settled.then(() => {
      if (queues.get(id) === settled) queues.delete(id)
    })
    return run
  }

  async function describeTools(refs: readonly ToolRef[]): Promise<ToolRefView[]> {
    const connectors = await gateway.list()
    const listings = new Map<string, readonly ToolInfo[]>()
    for (const connector of new Set(refs.map((ref) => ref.connector))) {
      const listed = await gateway.listTools(connector)
      if (listed.ok) listings.set(connector, listed.value)
    }
    return refs.map((ref) => {
      const info = listings.get(ref.connector)?.find((tool) => tool.name === ref.tool)
      const connector = connectors.find((candidate) => candidate.id === ref.connector)
      return {
        connector: ref.connector,
        connectorName: connector?.name ?? ref.connector,
        connectorUrl: connector?.url ?? '',
        tool: ref.tool,
        title: info?.title ?? info?.annotations?.title,
        description: info?.description,
        readOnly: info?.annotations?.readOnlyHint === true,
        available: info !== undefined
      }
    })
  }

  async function validateTools(refs: readonly ToolRef[]): Promise<string | undefined> {
    const connectors = await gateway.list()
    const problems: string[] = []
    for (const ref of refs) {
      if (!connectors.some((connector) => connector.id === ref.connector)) {
        problems.push(`"${ref.connector}" is not a connector. Connectors: ${connectors.map((connector) => connector.id).join(', ') || 'none'}.`)
        continue
      }
      const listed = await gateway.listTools(ref.connector)
      if (listed.ok && !listed.value.some((tool) => tool.name === ref.tool)) {
        problems.push(`"${ref.connector}" has no tool "${ref.tool}". Its tools: ${listed.value.map((tool) => tool.name).join(', ')}.`)
      }
    }
    return problems.length === 0 ? undefined : problems.join(' ')
  }

  function checkHtml(html: string | undefined): string | undefined {
    if (html !== undefined && Buffer.byteLength(html) > MAX_HTML_BYTES) return `The html is larger than ${MAX_HTML_BYTES / 1024} KB.`
    return undefined
  }

  async function connectorUrls(): Promise<Map<string, string>> {
    return new Map((await gateway.list()).map((connector) => [connector.id, connector.url]))
  }

  // An approval counts for one tool on the server that the connector pointed
  // at when the user approved. A connector that is gone, or that points at
  // another server now, has no approval.
  function isApproved(approved: readonly ApprovedTool[], ref: ToolRef, urls: ReadonlyMap<string, string>): boolean {
    const url = urls.get(ref.connector)
    return url !== undefined && approved.some((entry) => toolKey(entry) === toolKey(ref) && entry.url === url)
  }

  async function view(manifest: ArtifactManifest): Promise<ArtifactView> {
    const approved = await readApprovedTools(store, manifest.id)
    const urls = await connectorUrls()
    // A tool on a connector that is gone cannot be approved: no server is there
    // to approve. Its calls fail until the connector is back, and the rest of
    // the artifact works.
    const pending = manifest.tools.filter((ref) => urls.has(ref.connector) && !isApproved(approved ?? [], ref, urls))
    return {
      id: manifest.id,
      title: manifest.title,
      updatedAt: manifest.updatedAt,
      src: artifactUrl(manifest.id, manifest.updatedAt),
      sandbox: ARTIFACT_IFRAME_SANDBOX,
      needsApproval: pending.length === 0 ? [] : await describeTools(pending),
      approvalReason: approved === undefined ? 'first-time' : 'changed'
    }
  }

  // The agent can replace the page of an artifact that the user approved. The
  // user approved one version of the artifact, so a tool that can change data
  // loses its approval when the page or the tool list changes. A read-only tool
  // keeps it: the agent can call that tool in the chat without a question too.
  async function approvalsAfterChange(id: string, tools: readonly ToolRef[]): Promise<ApprovedTool[] | undefined> {
    const approved = await readApprovedTools(store, id)
    if (approved === undefined) return undefined
    const stillDeclared = approved.filter((entry) => tools.some((ref) => toolKey(ref) === toolKey(entry)))
    const described = await describeTools(stillDeclared)
    return stillDeclared.filter((entry, index) => described[index]!.readOnly && described[index]!.connectorUrl === entry.url)
  }

  async function open(id: string): Promise<OpenArtifactResult> {
    const artifact = await readArtifact(store, id)
    if (!artifact.ok) {
      return {
        ok: false,
        message: artifact.error.kind === 'not-found' ? 'This artifact no longer exists.' : 'This artifact is damaged and cannot open.'
      }
    }
    return { ok: true, artifact: await view(artifact.value.manifest) }
  }

  const hostTools: HostTool[] = [
    {
      name: 'artifact_create',
      title: 'Create artifact',
      description:
        'Create an artifact: a small interactive UI that opens in a panel next to the chat and stays in the app after the chat ends. Use it when the user wants a view, a form or a tool over their connected data. Returns the artifact id.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'A short name for the artifact, at most 80 characters.' },
          html: { type: 'string', description: HTML_DESCRIPTION },
          tools: TOOL_REF_SCHEMA
        },
        required: ['title', 'html'],
        additionalProperties: false
      },
      async handler(args) {
        const input = CreateInput.safeParse(args)
        if (!input.success) return inputError(input.error)
        const problem = checkHtml(input.data.html) ?? (await validateTools(input.data.tools))
        if (problem) return textResult(problem, true)
        const created = await createArtifact(store, input.data)
        if (!created.ok) return textResult(describeStoreError(created.error), true)
        onAgentChange({ action: 'created', manifest: created.value })
        emit({ type: 'created', id: created.value.id })
        return textResult(JSON.stringify({ id: created.value.id, title: created.value.title }))
      }
    },
    {
      name: 'artifact_update',
      title: 'Update artifact',
      description:
        'Replace the title, the html or the declared tools of an existing artifact. Omit a field to keep it. After a change of the html or the tools, the user approves again before the artifact can call a tool that changes data or a tool that is new.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The artifact id from artifact_create or artifact_list.' },
          title: { type: 'string' },
          html: { type: 'string', description: 'The full new body. Same rules as artifact_create.' },
          tools: TOOL_REF_SCHEMA
        },
        required: ['id'],
        additionalProperties: false
      },
      async handler(args) {
        const input = UpdateInput.safeParse(args)
        if (!input.success) return inputError(input.error)
        const { id, ...changes } = input.data
        const problem = checkHtml(changes.html) ?? (changes.tools ? await validateTools(changes.tools) : undefined)
        if (problem) return textResult(problem, true)
        const updated = await inTurn(id, async () => {
          if (changes.html !== undefined || changes.tools !== undefined) {
            const current = await readArtifact(store, id)
            if (!current.ok) return current
            // The approval shrinks before the new page exists, so the new page never runs with the old approval.
            const kept = await approvalsAfterChange(id, changes.tools ?? current.value.manifest.tools)
            if (kept !== undefined) await writeApprovedTools(store, id, kept)
          }
          return updateArtifact(store, id, changes)
        })
        if (!updated.ok) return textResult(describeStoreError(updated.error), true)
        onAgentChange({ action: 'updated', manifest: updated.value })
        emit({ type: 'updated', id: updated.value.id })
        return textResult(JSON.stringify({ id: updated.value.id, title: updated.value.title }))
      }
    },
    {
      name: 'artifact_list',
      title: 'List artifacts',
      description: 'List the artifacts that exist in the app, with their ids, titles and declared tools.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true },
      async handler() {
        const artifacts = (await listArtifacts(store)).flatMap((entry) =>
          entry.ok ? [{ id: entry.value.id, title: entry.value.title, updatedAt: entry.value.updatedAt, tools: entry.value.tools }] : []
        )
        return textResult(JSON.stringify({ artifacts }))
      }
    }
  ]

  return {
    hostTools,
    open,

    async list() {
      const entries = (await listArtifacts(store)).map((entry): ArtifactListEntry & { sortKey: string } =>
        entry.ok
          ? { ok: true, id: entry.value.id, title: entry.value.title, updatedAt: entry.value.updatedAt, sortKey: entry.value.updatedAt }
          : { ok: false, id: 'id' in entry.error ? entry.error.id : '', sortKey: '' }
      )
      return entries.sort((a, b) => b.sortKey.localeCompare(a.sortKey)).map(({ sortKey: _sortKey, ...entry }) => entry)
    },

    // The user approves what the screen showed: one version of the artifact,
    // and each tool on the server that its connector pointed at then. A
    // connector that points at another server now is not in that answer, so
    // the next view asks about it.
    async approve(id, version, shown) {
      const approved = await inTurn(id, async () => {
        const artifact = await readArtifact(store, id)
        if (!artifact.ok) return false
        // The agent changed the artifact after the screen appeared. The user
        // did not see this version, so the answer approves nothing.
        if (artifact.value.manifest.updatedAt !== version) return true
        const current = (await readApprovedTools(store, id)) ?? []
        const added = shown.map(({ connector, tool, url }) => ({ connector, tool, url }))
        return (await writeApprovedTools(store, id, [...current, ...added])).ok
      })
      if (!approved) return { ok: false, message: 'This artifact no longer exists.' }
      return open(id)
    },

    async remove(id) {
      await deleteArtifact(store, id)
      emit({ type: 'list-changed' })
    },

    // The one gate between an artifact and a connector. The stored manifest
    // and the stored approval decide, never anything that the page sends.
    async callTool(id, connector, tool, args) {
      const artifact = await readArtifact(store, id)
      if (!artifact.ok) return { ok: false, message: 'This artifact no longer exists.' }
      const ref: ToolRef = { connector, tool }
      if (!isDeclared(artifact.value.manifest, ref)) {
        return { ok: false, message: `This artifact did not declare the tool ${connector}/${tool}, so the app refused the call.` }
      }
      const urls = await connectorUrls()
      if (!urls.has(connector)) return { ok: false, message: describeGatewayError('unknown_connector', connector) }
      const approved = (await readApprovedTools(store, artifact.value.manifest.id)) ?? []
      if (!isApproved(approved, ref, urls)) {
        return { ok: false, message: `You have not approved the tool ${connector}/${tool} for this artifact.` }
      }
      if (typeof args !== 'object' || args === null || Array.isArray(args)) {
        return { ok: false, message: 'Tool arguments must be an object.' }
      }
      const result = await gateway.callTool(connector, tool, args as Record<string, unknown>)
      if (!result.ok) return { ok: false, message: describeGatewayError(result.error.kind, connector) }
      return { ok: true, result: result.value }
    }
  }
}

function describeStoreError(error: { kind: string; id?: string; issues?: string[] }): string {
  if (error.kind === 'not-found') return `No artifact has the id ${error.id}. Call artifact_list for the ids.`
  return `The artifact is not valid: ${(error.issues ?? []).join('; ')}`
}

function describeGatewayError(kind: 'unknown_connector' | 'needs_reauth' | 'upstream_failed', connector: string): string {
  switch (kind) {
    case 'unknown_connector':
      return `The connector ${connector} is not connected. Add it again in the sidebar.`
    case 'needs_reauth':
      return `The connector ${connector} needs you to reconnect it in the sidebar.`
    case 'upstream_failed':
      return `The connector ${connector} did not answer. Try again.`
  }
}
