import { connectorId, type HostTool, type McpGateway, type ToolResult } from '@ultra-desktop/mcp-gateway'
import type { ToolRef } from './artifact-store'
import { HOST_SERVER_NAME } from './chat-service'
import { codeProblem } from './server-code'
import {
  createServer,
  declaredConnectors,
  definitionOf,
  hasSameContent,
  invalid,
  keptApproval,
  LOCAL_SERVER_NAME,
  MAX_TOOL_NAME_LENGTH,
  parseServerDefinition,
  readServer,
  serverIds,
  ServerIdSchema,
  serverState,
  updateServer,
  writeServerApproval,
  type ConnectorUrls,
  type InvalidDefinition,
  type ReadServerError,
  type Result,
  type ServerManifest,
  type ServerState,
  type ServerStore,
  type ServerVersion,
  type StoredServer
} from './server-store'
import { createTurns } from './turns'

/** The names of the MCP servers of the app. No connector and no local server gets one as its id. */
export const RESERVED_IDS: readonly string[] = [HOST_SERVER_NAME, LOCAL_SERVER_NAME]

export interface ServerView {
  readonly manifest: ServerManifest
  readonly code: string
  readonly version: ServerVersion
  readonly state: ServerState
}

/** What the approval screen showed when the user answered. */
export interface SeenServer {
  readonly version: string
  /** The URL of each connector in `upstream`, by connector id. */
  readonly upstreamUrls: Readonly<Record<string, string>>
}

export type ApproveServerError =
  | ReadServerError
  /** The agent changed the server after the screen appeared. */
  | { readonly kind: 'changed' }
  /** The screen showed no URL for these connectors, for example because they are gone. */
  | { readonly kind: 'url-not-seen'; readonly connectors: readonly string[] }

export interface ServerService {
  readonly hostTools: readonly HostTool[]
  read(id: string): Promise<Result<ServerView, ReadServerError>>
  /** Records that the user approved what the screen showed. The agent cannot reach this function. */
  approve(id: string, seen: SeenServer): Promise<Result<ServerView, ApproveServerError>>
}

const DEFINITION_PROPERTIES = {
  name: { type: 'string', description: 'A short name for the user, at most 80 characters. The app makes the id from it.' },
  description: { type: 'string', description: 'What the server does, in one or two sentences for the user.' },
  tools: {
    type: 'array',
    description: 'Every tool that the program adds with ultra.addTool, under the same name. The user sees this list.',
    items: {
      type: 'object',
      properties: {
        name: { type: 'string', description: `Letters, digits, "_" and "-", at most ${MAX_TOOL_NAME_LENGTH} characters, and no "__".` },
        description: { type: 'string', description: 'What the tool does and what it returns.' },
        inputSchema: { type: 'object', description: 'A JSON Schema (draft 2020-12) of the arguments, with "type": "object" at the top.' },
        readOnly: { type: 'boolean', description: 'true only when a call changes nothing, also not in the memory of the server.' }
      },
      required: ['name', 'description', 'inputSchema', 'readOnly'],
      additionalProperties: false
    }
  },
  upstream: {
    type: 'array',
    description: 'Every connector tool that the program calls. Leave it out when there is none. A tool of another local server is not allowed.',
    items: {
      type: 'object',
      properties: {
        connector: { type: 'string', description: 'The connector id: the name of the MCP server that provides the tool.' },
        tool: { type: 'string', description: 'The tool name on that connector.' }
      },
      required: ['connector', 'tool'],
      additionalProperties: false
    }
  },
  code: { type: 'string', description: 'The whole program: one classic script of at most 1 MB, without import.' }
} as const

const STATE_NOTES: Record<ServerState, string> = {
  'needs-approval':
    'Stored, needs approval. This version of the app cannot ask the user for the approval and cannot run a local server, so nobody can use its tools now. Tell the user that.',
  approved: 'Stored, and the approval of the user still counts. This version of the app cannot run a local server, so nobody can use its tools now. Tell the user that.'
}

export function createServerService({ store, gateway }: { readonly store: ServerStore; readonly gateway: McpGateway }): ServerService {
  // An update and an answer of the user both rewrite the approval of a server,
  // and a reader must not see half of an update. So the work on one server runs
  // one at a time.
  const inTurn = createTurns()
  // A new server takes a free id, and an upstream list must not name a local
  // server. Each one decides about ids that the other one uses, so both run in
  // this one turn, from the check until the write. No server has this id.
  const IDS = ''

  async function connectorUrls(): Promise<ConnectorUrls> {
    return new Map((await gateway.list()).map((connector) => [connector.id, connector.url]))
  }

  async function viewOf(server: StoredServer): Promise<ServerView> {
    const { manifest, code, version } = server
    return { manifest, code, version, state: serverState(server, await connectorUrls()) }
  }

  /** Compares the declared upstream tools with the present tool lists of the connectors. */
  async function checkUpstream(refs: readonly ToolRef[]): Promise<{ problems: string[]; writes: boolean }> {
    const localIds = new Set<string>([LOCAL_SERVER_NAME, ...(await serverIds(store))])
    const connectorIds = (await gateway.list()).map((connector) => connector.id).filter((id) => !localIds.has(id))
    const listings = new Map<string, Awaited<ReturnType<McpGateway['listTools']>>>()
    const problems: string[] = []
    let writes = false
    for (const [index, { connector, tool }] of refs.entries()) {
      const at = `upstream.${index}`
      if (localIds.has(connector)) {
        problems.push(`${at}: "${connector}" is a local server, and a local server cannot call another one. Remove it.`)
        continue
      }
      if (!connectorIds.includes(connector)) {
        problems.push(`${at}: "${connector}" is not a connector. Connectors: ${connectorIds.join(', ') || 'none'}.`)
        continue
      }
      const listed = listings.get(connector) ?? (await gateway.listTools(connector))
      listings.set(connector, listed)
      if (!listed.ok) {
        problems.push(`${at}: the app cannot read the tools of "${connector}" now. Ask the user to reconnect it in the sidebar, or remove its tools from the list.`)
        continue
      }
      const info = listed.value.find((candidate) => candidate.name === tool)
      if (!info) problems.push(`${at}: "${connector}" has no tool "${tool}". Its tools: ${listed.value.map(({ name }) => name).join(', ') || 'none'}.`)
      // The same rule as for a call in the chat: a tool writes unless its connector says that it only reads.
      if (info?.annotations?.readOnlyHint !== true) writes = true
    }
    return { problems, writes }
  }

  async function create(args: Readonly<Record<string, unknown>>): Promise<Result<ServerView, InvalidDefinition>> {
    const definition = parseServerDefinition(args)
    if (!definition.ok) return definition
    const { name, code, upstream } = definition.value
    const inCode = await codeProblem(code)
    return inTurn(IDS, async () => {
      const problems = [inCode, ...(await checkUpstream(upstream)).problems].filter((problem) => problem !== undefined)
      if (problems.length > 0) return invalid(problems)
      const taken = new Set([
        ...RESERVED_IDS,
        ...(await gateway.list()).map((connector) => connector.id),
        ...(await serverIds(store)),
        // The user can remove a connector that a server declares, also one that this server declares.
        ...(await declaredConnectors(store)),
        ...upstream.map(({ connector }) => connector)
      ])
      const id = ServerIdSchema.parse(connectorId(name, taken))
      return { ok: true, value: await viewOf(await createServer(store, id, definition.value)) }
    })
  }

  type Update = { readonly changed: boolean; readonly server: ServerView }

  async function update(
    id: string,
    changes: Readonly<Record<string, unknown>>
  ): Promise<Result<Update, ReadServerError | InvalidDefinition>> {
    const stored = await readServer(store, id)
    if (!stored.ok) return stored
    const current = stored.value
    const definition = parseServerDefinition({ ...definitionOf(current), ...changes })
    if (!definition.ok) return definition
    const next = definition.value
    if (hasSameContent(current, next)) return { ok: true, value: { changed: false, server: await viewOf(current) } }

    const inCode = next.code === current.code ? undefined : await codeProblem(next.code)
    return inTurn(IDS, async () => {
      const upstream = await checkUpstream(next.upstream)
      const problems = [inCode, ...upstream.problems].filter((problem) => problem !== undefined)
      if (problems.length > 0) return invalid(problems)
      // The URLs come after the tool lists. When a connector moved to another
      // server before its list arrived, its URL differs from the approved one.
      const kept = keptApproval(current, next, { urls: await connectorUrls(), upstreamWrites: upstream.writes })
      return { ok: true, value: { changed: true, server: await viewOf(await updateServer(store, current, next, kept)) } }
    })
  }

  async function describeError(error: ReadServerError | InvalidDefinition, tool: string): Promise<string> {
    switch (error.kind) {
      case 'invalid':
        return `Nothing was stored. Correct this and call ${tool} again:\n${error.problems.map((problem) => `- ${problem}`).join('\n')}`
      case 'not-found':
        return `No local server has the id "${error.id}". Local servers: ${(await serverIds(store)).join(', ') || 'none'}.`
      case 'damaged':
        return `The files of the local server "${error.id}" are damaged, so it cannot change. Make a new one with server_create. ${error.problems.join(' ')}`
    }
  }

  const hostTools: HostTool[] = [
    {
      name: 'server_create',
      title: 'Create local server',
      description:
        'Store a new local server: one JavaScript program that provides tools, and its manifest. Your instructions say when to make one and what the program can use. The app checks the content and does not run it. Returns the id that the app gave to the server.',
      inputSchema: { type: 'object', properties: DEFINITION_PROPERTIES, required: ['name', 'description', 'tools', 'code'], additionalProperties: false },
      async handler(args) {
        const created = await create(args)
        if (!created.ok) return textResult(await describeError(created.error, 'server_create'), true)
        return stored('created', created.value)
      }
    },
    {
      name: 'server_update',
      title: 'Update local server',
      description:
        'Change a local server. Omit a field to keep it. A list that you give replaces the whole list. The user must approve the server again when the change adds a tool or an upstream tool, and at each change while the server declares an upstream tool that can change data.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string', description: 'The id from server_create.' }, ...DEFINITION_PROPERTIES },
        required: ['id'],
        additionalProperties: false
      },
      async handler({ id, ...changes }) {
        if (typeof id !== 'string') return textResult('id: give the id of the local server from server_create.', true)
        const updated = await inTurn(id, () => update(id, changes))
        if (!updated.ok) return textResult(await describeError(updated.error, 'server_update'), true)
        return stored(updated.value.changed ? 'updated' : 'unchanged', updated.value.server)
      }
    }
  ]

  async function read(id: string): Promise<Result<ServerView, ReadServerError>> {
    const server = await readServer(store, id)
    return server.ok ? { ok: true, value: await viewOf(server.value) } : server
  }

  return {
    hostTools,
    read: (id) => inTurn(id, () => read(id)),

    approve: (id, seen) =>
      inTurn(id, async () => {
        const server = await readServer(store, id)
        if (!server.ok) return server
        const { manifest, version } = server.value
        if (seen.version !== version) return { ok: false, error: { kind: 'changed' } }
        const connectors = [...new Set(manifest.upstream.map(({ connector }) => connector))]
        const notSeen = connectors.filter((connector) => !seen.upstreamUrls[connector])
        if (notSeen.length > 0) return { ok: false, error: { kind: 'url-not-seen', connectors: notSeen } }
        const upstreamUrls = Object.fromEntries(connectors.map((connector) => [connector, seen.upstreamUrls[connector]!]))
        await writeServerApproval(store, manifest.id, { version, upstreamUrls, approvedAt: new Date().toISOString() })
        return read(id)
      })
  }
}

function stored(result: 'created' | 'updated' | 'unchanged', { manifest, state }: ServerView): ToolResult {
  return textResult(JSON.stringify({ id: manifest.id, result, state, note: STATE_NOTES[state] }))
}

function textResult(text: string, isError = false): ToolResult {
  return { content: [{ type: 'text', text }], isError }
}
