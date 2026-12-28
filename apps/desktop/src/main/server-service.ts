import { connectorId, type HostTool, type McpGateway, type ToolResult } from '@ultra-desktop/mcp-gateway'
import type { LocalServerEvent, LocalServerStatus } from '../shared/local-servers'
import type { ToolRef } from './artifact-store'
import { HOST_SERVER_NAME } from './chat-service'
import { codeProblem } from './server-code'
import { count, MAX_ARGUMENTS_LENGTH, MAX_OPEN_ARGUMENTS_LENGTH, MAX_OPEN_CALLS } from './server-limits'
import { createServerRuns, type CallResult } from './server-runs'
import type { ServerRuntime } from './server-runtime'
import { codeOf, readExport, readStorage, writeExport, writeStorage, type Entries } from './server-storage'
import {
  createServer,
  dataFiles,
  declaredConnectors,
  definitionOf,
  deleteServer,
  hasSameContent,
  invalid,
  keptApproval,
  LOCAL_SERVER_NAME,
  MAX_TOOL_NAME_LENGTH,
  parseServerDefinition,
  readServer,
  serverIds,
  ServerIdSchema,
  updateServer,
  writeServerApproval,
  type ConnectorUrls,
  type InvalidDefinition,
  type ReadServerError,
  type Result,
  type ServerManifest,
  type ServerStore,
  type ServerVersion,
  type StoredServer
} from './server-store'
import { createTurns } from './turns'

/** The names of the MCP servers of the app. No connector and no local server gets one as its id. */
export const RESERVED_IDS: readonly string[] = [HOST_SERVER_NAME, LOCAL_SERVER_NAME]

export type ServerView = {
  readonly manifest: ServerManifest
  readonly code: string
  readonly version: ServerVersion
} & LocalServerStatus

/** What the approval screen showed when the user answered. */
export interface SeenServer {
  readonly version: string
  /** The URL of each connector in `upstream`, by connector id. */
  readonly upstreamUrls: Readonly<Record<string, string>>
}

export interface ToolCall {
  readonly tool: string
  readonly args: Readonly<Record<string, unknown>>
  /** The version that the caller checked. The call runs on this version or not at all. */
  readonly version: string
}

export type ApproveServerError =
  | ReadServerError
  /** The agent changed the server after the screen appeared. */
  | { readonly kind: 'changed' }
  /** The screen showed no URL for these connectors, for example because they are gone. */
  | { readonly kind: 'url-not-seen'; readonly connectors: readonly string[] }

export type DataError =
  | ReadServerError
  /** The agent did not change the server yet, so no snapshot exists. */
  | { readonly kind: 'no-snapshot'; readonly id: string }
  /** The app cannot read or write the file. The storage of the server did not change. */
  | { readonly kind: 'file'; readonly problem: string }

/** The agent reaches only `hostTools`. */
export interface ServerService {
  readonly hostTools: readonly HostTool[]
  /** Starts each approved server. Call it once, at the start of the app. */
  startAll(): Promise<void>
  read(id: string): Promise<Result<ServerView, ReadServerError>>
  /** Records that the user approved what the screen showed, and starts the server. */
  approve(id: string, seen: SeenServer): Promise<Result<ServerView, ApproveServerError>>
  callTool(id: string, call: ToolCall): Promise<CallResult>
  exportData(id: string, path: string): Promise<Result<undefined, DataError>>
  /** Replaces the storage with the content of a file from `exportData`. */
  importData(id: string, path: string): Promise<Result<ServerView, DataError>>
  /** Goes back to the storage from before the last change by the agent. The snapshot stays. */
  restoreData(id: string): Promise<Result<ServerView, DataError>>
  /** Deletes the server with its code, its approval, its storage and its snapshot. Also deletes a folder that holds no server. */
  remove(id: string): Promise<Result<undefined, ReadServerError>>
  /** Ends all programs at once, when the app quits. */
  close(): void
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

const NO_PATH_TO_TOOLS = 'This version of the app cannot call its tools from the chat or from an artifact yet. Tell the user that.'
const noteOf = (status: LocalServerStatus): string => (status.state === 'error' ? ERROR_NOTES[status.cause] : STATE_NOTES[status.state])
const STATE_NOTES: Record<Exclude<LocalServerStatus['state'], 'error'>, string> = {
  'needs-approval':
    'Stored, needs approval. This version of the app has no screen for the approval yet, so the server does not run and nobody can use its tools now. Tell the user that.',
  running: `Stored. The approval of the user still counts, and the server runs. ${NO_PATH_TO_TOOLS}`,
  stopped: `Stored. The approval of the user still counts. The server stopped for the given reason and starts again at the next call. ${NO_PATH_TO_TOOLS}`
}
const ERROR_NOTES = {
  program: 'Stored. The approval of the user still counts, but the server did not start for the given reason. Correct it with server_update.',
  data: 'Stored. The approval of the user still counts, but the server does not run, because the app cannot read its data. No server_update corrects that. The user can import or restore the data, and this version of the app has no screen for it yet. Tell the user that.'
}

export function createServerService(options: {
  readonly store: ServerStore
  readonly gateway: McpGateway
  readonly runtime: ServerRuntime
  readonly emit: (event: LocalServerEvent) => void
  readonly log: Pick<Console, 'warn'>
}): ServerService {
  const { store, gateway, runtime, emit, log } = options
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

  const runs = createServerRuns({ store, runtime, connectorUrls, emit, log })
  const openCalls = new Map<string, { calls: number; length: number }>()

  /** Also starts or stops the program, so the state is never older than the server that it belongs to. */
  async function viewOf(server: StoredServer): Promise<ServerView> {
    const { manifest, code, version } = server
    return { manifest, code, version, ...(await runs.settle(server)) }
  }

  async function settleAll(): Promise<void> {
    const settle = async (id: string) => {
      const server = await read(id)
      if (!server.ok) log.warn(`the local server ${id} did not start: ${server.error.kind}`)
    }
    await Promise.all((await serverIds(store)).map((id) => inTurn(id, () => settle(id)).catch((error: unknown) => log.warn(`the local server ${id} failed: ${String(error)}`))))
  }
  // An approval counts only while each upstream connector points at the server that the user saw.
  gateway.onChange(() => void settleAll().catch((error: unknown) => log.warn(`the local servers could not be checked: ${String(error)}`)))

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
    const updated = await inTurn(IDS, async () => {
      const upstream = await checkUpstream(next.upstream)
      const problems = [inCode, ...upstream.problems].filter((problem) => problem !== undefined)
      if (problems.length > 0) return invalid(problems)
      // The URLs come after the tool lists. When a connector moved to another
      // server before its list arrived, its URL differs from the approved one.
      const kept = keptApproval(current, next, { urls: await connectorUrls(), upstreamWrites: upstream.writes })
      // Waits for the running call, and each other create and update waits with it, at most for the time limit of the call.
      await runs.stop(current.manifest.id, 'The agent changed the server. Read its tools again and repeat the call.', 'after-the-call')
      return { ok: true, value: await updateServer(store, current, next, kept) } as const
    }).catch(async (error: unknown) => {
      // The update stopped the program and then failed, for example because the disk is full.
      await read(id)
      throw error
    })
    // Outside of the turn for the ids: the start of the new program holds no other server.
    return updated.ok ? { ok: true, value: { changed: true, server: await viewOf(updated.value) } } : updated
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

  /** A program can hold its data in variables, so it stops before the change and starts again after it. */
  async function replaceData(server: StoredServer, entries: Entries): Promise<Result<ServerView, DataError>> {
    const { id } = server.manifest
    await runs.stop(id, 'The user replaced the data of the server. Repeat the call.', 'after-the-call')
    const problem = await writeStorage(dataFiles(store, id).storage, entries).then(
      () => undefined,
      (error: unknown) => `The app could not write the storage (${codeOf(error)}).`
    )
    const view = await viewOf(server)
    return problem === undefined ? { ok: true, value: view } : { ok: false, error: { kind: 'file', problem } }
  }

  return {
    hostTools,
    startAll: settleAll,
    read: (id) => inTurn(id, () => read(id)),

    approve: (id, seen) =>
      inTurn(id, async () => {
        const server = await readServer(store, id)
        if (!server.ok) return server
        const { manifest, version } = server.value
        if (seen.version !== version) return { ok: false, error: { kind: 'changed' } }
        const connectors = [...new Set(manifest.upstream.map(({ connector }) => connector))]
        // Each object also has the names of its prototype, and "constructor" is a valid id of a connector.
        const wasSeen = (connector: string) => Object.hasOwn(seen.upstreamUrls, connector) && typeof seen.upstreamUrls[connector] === 'string' && seen.upstreamUrls[connector] !== ''
        const notSeen = connectors.filter((connector) => !wasSeen(connector))
        if (notSeen.length > 0) return { ok: false, error: { kind: 'url-not-seen', connectors: notSeen } }
        const upstreamUrls = Object.fromEntries(connectors.map((connector) => [connector, seen.upstreamUrls[connector]!]))
        await writeServerApproval(store, manifest.id, { version, upstreamUrls, approvedAt: new Date().toISOString() })
        return read(id)
      }),

    async callTool(id, { tool, args: givenArgs, version }) {
      const args = JSON.stringify(givenArgs)
      if (args.length > MAX_ARGUMENTS_LENGTH) return { ok: false, message: `The arguments are longer than ${count(MAX_ARGUMENTS_LENGTH)} characters.` }
      const open = openCalls.get(id) ?? { calls: 0, length: 0 }
      if (open.calls >= MAX_OPEN_CALLS) return { ok: false, message: `${MAX_OPEN_CALLS} calls of this server did not end yet. Wait for one of them.` }
      if (open.length + args.length > MAX_OPEN_ARGUMENTS_LENGTH) {
        return { ok: false, message: `The arguments of the calls that did not end yet are together longer than ${count(MAX_OPEN_ARGUMENTS_LENGTH)} characters. Wait for one of them.` }
      }
      open.calls += 1
      open.length += args.length
      openCalls.set(id, open)
      try {
        // The turn ends when the call is in the queue of the program, so a long call holds only the calls behind it.
        const { result } = await inTurn(id, async () => {
          const running = runs.serverOf(id)
          const server = running ? ({ ok: true, value: running } as const) : await readServer(store, id)
          if (server.ok) return runs.call(server.value, { tool, args, version })
          const message = server.error.kind === 'damaged' ? `The files of the local server "${id}" are damaged.` : `No local server has the id "${id}".`
          return { result: { ok: false, message } as const }
        })
        return await result
      } catch (error) {
        log.warn(`the local server ${id} got no call: ${String(error)}`)
        return { ok: false, message: 'The app cannot check this server now, for example because it cannot read the list of connectors. Try again later.' }
      } finally {
        open.calls -= 1
        open.length -= args.length
        if (open.calls === 0) openCalls.delete(id)
      }
    },

    // The file always holds everything that a `set` reported as stored, so the program can run on.
    exportData: (id, path) =>
      inTurn(id, async () => {
        const server = await readServer(store, id)
        if (!server.ok) return server
        const entries = await readStorage(dataFiles(store, server.value.manifest.id).storage)
        const written = entries?.ok ? await writeExport(path, entries.value) : (entries ?? { ok: false, error: 'The storage file is missing.' })
        return written.ok ? { ok: true, value: undefined } : { ok: false, error: { kind: 'file', problem: written.error } }
      }),

    importData: (id, path) =>
      inTurn(id, async () => {
        const server = await readServer(store, id)
        if (!server.ok) return server
        const entries = await readExport(path)
        if (!entries.ok) return { ok: false, error: { kind: 'file', problem: entries.error } }
        return replaceData(server.value, entries.value)
      }),

    restoreData: (id) =>
      inTurn(id, async () => {
        const server = await readServer(store, id)
        if (!server.ok) return server
        const entries = await readStorage(dataFiles(store, server.value.manifest.id).snapshot)
        if (!entries) return { ok: false, error: { kind: 'no-snapshot', id } }
        if (!entries.ok) return { ok: false, error: { kind: 'file', problem: entries.error } }
        return replaceData(server.value, entries.value)
      }),

    remove: (id) =>
      inTurn(id, async () => {
        const known = (await serverIds(store)).find((candidate) => candidate === id)
        if (known === undefined) return { ok: false, error: { kind: 'not-found', id } }
        await runs.stop(known, 'The user removed the server.', 'now')
        await deleteServer(store, known)
        runs.announceRemoval(known)
        return { ok: true, value: undefined }
      }),

    close: () => runs.close()
  }
}

function stored(result: 'created' | 'updated' | 'unchanged', { manifest, ...server }: ServerView): ToolResult {
  const reason = 'reason' in server ? server.reason : undefined
  return textResult(JSON.stringify({ id: manifest.id, result, state: server.state, reason, note: noteOf(server) }))
}

function textResult(text: string, isError = false): ToolResult {
  return { content: [{ type: 'text', text }], isError }
}
