import {
  AgentExitedError,
  resumeAgentSession,
  startAgentSession,
  type AgentDefinition,
  type AgentSession,
  type ConfigOptionValue
} from '@ultra-desktop/agent-runner'
import {
  startAgentEndpoint,
  type AgentEndpoint,
  type AgentToolCall,
  type AgentToolEvent,
  type HostTool,
  type Logger,
  type McpGateway
} from '@ultra-desktop/mcp-gateway'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import {
  emptyChat,
  reduceChat,
  type ApprovalDecision,
  type ArtifactCard,
  type ChatEvent,
  type ChatItem,
  type ChatState,
  type ChatStatus
} from '../shared/chat'
import { MAX_TITLE_LENGTH, type OpenSessionResult, type SessionEvent, type SessionMatch, type SessionSummary, type SessionView } from '../shared/sessions'
import type { ActionResult } from '../shared/ultra-api'
import { createCoalescedWriter, type CoalescedWriter } from './coalesced-writer'
import type { SessionChange, SessionId, SessionRecord, SessionStore } from './session-store'
import { createTurns } from './turns'

export const HOST_SERVER_NAME = 'ultra'
const HOST_DISPLAY_NAME = 'Ultra Desktop'
/** The messages of a running session reach the disk at most this long after an event. */
const WRITE_INTERVAL_MS = 200

export interface SessionServiceOptions {
  readonly store: SessionStore
  readonly gateway: McpGateway
  /** The tools of the app for the agent of one session. `addCard` puts an artifact card into that session. */
  readonly hostTools: (addCard: (card: ArtifactCard) => void) => readonly HostTool[]
  /** The agent to start, given the names of the MCP servers that it gets. */
  readonly resolveAgent: (serverNames: readonly string[]) => Promise<AgentDefinition>
  readonly workspaceDir: string
  readonly env: NodeJS.ProcessEnv
  readonly log: Logger
  readonly emit: (event: SessionEvent) => void
}

export interface SessionService {
  list(): Promise<SessionSummary[]>
  /** Shows a stored session. An idle session gets an agent again, with the connectors of this moment. */
  open(id: string): Promise<OpenSessionResult>
  /** Shows an empty session. The session on the screen before leaves it. */
  openNew(): void
  /** Stores a new session with its first message, shows it, and sends the message. */
  create(text: string): Promise<SessionView>
  send(id: string, text: string): Promise<void>
  stop(id: string): Promise<void>
  /** Starts the agent of a failed session on the screen again, with the agent session and the memory that it had. */
  restart(id: string): Promise<void>
  resolveApproval(id: string, callId: string, decision: ApprovalDecision): void
  rename(id: string, title: string): Promise<SessionSummary | undefined>
  setPinned(id: string, pinned: boolean): Promise<SessionSummary | undefined>
  setArchived(id: string, archived: boolean): Promise<ActionResult>
  remove(id: string): Promise<ActionResult>
  search(query: string): Promise<SessionMatch[]>
  /** Ends every agent and writes the messages of every session. The quit of the app waits for it. */
  close(): Promise<void>
}

interface PendingApproval {
  readonly key: string
  readonly resolve: (decision: ApprovalDecision) => void
}

/** One agent process and its endpoint. Everything that the process knows or waits for ends with it. */
interface AgentLink {
  /** The connectors that the agent got at its start, by connector id. */
  readonly served: Map<string, { readonly url: string; readonly name: string }>
  readonly waiting: Map<string, PendingApproval>
  opening: Promise<void>
  endpoint?: AgentEndpoint
  agent?: AgentSession
  closed: boolean
  stopped?: Promise<void>
}

/**
 * A session that the main process holds in memory because it runs or because it is on the screen. Any other
 * session exists only on disk and has no agent process.
 */
interface LiveSession {
  readonly id: SessionId
  record: SessionRecord
  state: ChatState
  textId?: string
  /** The tools that the user allowed for this session, as server URL and tool name. */
  readonly allowed: Set<string>
  readonly writer: CoalescedWriter<readonly ChatItem[]>
  link?: AgentLink
  stopRequested: boolean
}

class ResumeError extends Error {
  override readonly name = 'ResumeError'
}

const isBusy = (status: ChatStatus) => status === 'starting' || status === 'running'
const newId = (prefix: string) => `${prefix}-${randomUUID()}`

export function createSessionService(options: SessionServiceOptions): SessionService {
  const { store, gateway, hostTools, resolveAgent, workspaceDir, env, log, emit } = options
  const live = new Map<string, LiveSession>()
  // Turns, steps, record writes and agent stops that run. The quit of the app waits for all of them.
  const background = new Set<Promise<unknown>>()
  let onScreen: string | undefined
  let screenChanges = 0
  const inTurn = createTurns()

  function track<T>(work: Promise<T>): Promise<T> {
    background.add(work)
    void work.then(
      () => background.delete(work),
      () => background.delete(work)
    )
    return work
  }

  /**
   * The order of the actions on one session. An open, a message, a restart, an archive, a delete and a leave of the
   * screen each run as a step after the earlier steps of that session, so each step sees what the one before it left.
   * A turn runs outside: its start is a step, and Stop and the approvals do not wait for it.
   */
  function step<T>(id: string, work: () => Promise<T>): Promise<T> {
    return track(inTurn(id, work))
  }

  function summarize(record: SessionRecord, status: ChatStatus): SessionSummary {
    const { id, title, pinned, archived, lastActivityAt, unread } = record
    return { id, title, pinned, archived, lastActivityAt, unread, status }
  }

  const summaryOf = (record: SessionRecord) => {
    const session = live.get(record.id)
    return session ? summarize(session.record, session.state.status) : summarize(record, record.lastState)
  }

  const viewOf = (session: LiveSession): SessionView => ({ summary: summarize(session.record, session.state.status), chat: session.state })

  function dispatch(session: LiveSession, event: ChatEvent): void {
    if (event.type === 'item') session.textId = undefined
    const before = session.state
    session.state = reduceChat(before, event)
    emit({ type: 'chat', sessionId: session.id, event })
    if (session.state.items !== before.items) session.writer.schedule(session.state.items)
    if (session.state.status !== before.status) emit({ type: 'summary', summary: viewOf(session).summary })
  }

  async function updateRecord(id: string, change: SessionChange): Promise<SessionRecord | undefined> {
    const record = await store.update(id, change)
    const session = live.get(id)
    if (record && session) session.record = record
    if (record) emit({ type: 'summary', summary: summaryOf(record) })
    return record
  }

  function note(id: string, change: SessionChange): void {
    void track(updateRecord(id, change).catch((error: unknown) => log.warn(`could not store a change of session ${id}: ${describe(error)}`)))
  }

  function hold(record: SessionRecord, state: ChatState): LiveSession {
    const session: LiveSession = {
      id: record.id,
      record,
      state,
      allowed: new Set(),
      stopRequested: false,
      writer: createCoalescedWriter((items: readonly ChatItem[]) => store.writeMessages(record.id, items), {
        intervalMs: WRITE_INTERVAL_MS,
        onError: (error) => log.warn(`could not write the messages of session ${record.id}: ${describe(error)}`)
      })
    }
    live.set(record.id, session)
    return session
  }

  function show(id: string | undefined): void {
    const previous = onScreen
    onScreen = id
    screenChanges += 1
    const left = previous === undefined || previous === id ? undefined : live.get(previous)
    if (left) settle(left)
  }

  /** Lets go of a session that neither runs nor shows: its agent process ends and its messages reach the disk. */
  function settle(session: LiveSession): void {
    void step(session.id, async () => {
      if (onScreen === session.id || isBusy(session.state.status) || live.get(session.id) !== session) return
      live.delete(session.id)
      await endLink(session)
      await session.writer.flush()
    })
  }

  function denyWaiting(link: AgentLink): void {
    for (const approval of link.waiting.values()) approval.resolve('deny')
    link.waiting.clear()
  }

  /** Marks the link as over at once, then stops its agent, also one that still starts. */
  function closeLink(link: AgentLink): Promise<void> {
    link.closed = true
    denyWaiting(link)
    link.stopped ??= track(
      link.opening
        .catch(() => undefined)
        .then(() => Promise.allSettled([link.agent?.close(), link.endpoint?.close()]))
        .then(() => undefined)
    )
    return link.stopped
  }

  function endLink(session: LiveSession): Promise<void> {
    const link = session.link
    session.link = undefined
    return link ? closeLink(link) : Promise.resolve()
  }

  async function fail(session: LiveSession, link: AgentLink, message: string): Promise<void> {
    if (link.closed) return
    dispatch(session, { type: 'item', item: { kind: 'error', id: newId('error'), message } })
    dispatch(session, { type: 'status', status: 'failed' })
    note(session.id, { lastState: 'failed' })
    if (session.link === link) session.link = undefined
    await closeLink(link)
  }

  async function authorizeCall(session: LiveSession, link: AgentLink, call: AgentToolCall): Promise<boolean> {
    if (link.closed) return false
    if (call.source === 'host') return true
    // An agent talks only to the servers that it started with. When the user removed a connector and another
    // server now has its id, that server gets no call and inherits no approval.
    const served = link.served.get(call.server)
    if (!served) return false
    const now = (await gateway.list()).find((connector) => connector.id === call.server)
    if (link.closed || now?.url !== served.url) return false
    if (call.info?.annotations?.readOnlyHint === true) return true
    const key = `${served.url}\n${call.tool}`
    if (session.allowed.has(key)) return true
    dispatch(session, { type: 'tool-status', id: call.callId, status: 'awaiting-approval' })
    const decision = await new Promise<ApprovalDecision>((resolve) => link.waiting.set(call.callId, { key, resolve }))
    link.waiting.delete(call.callId)
    if (link.closed || decision === 'deny') return false
    if (decision === 'allow-chat') {
      session.allowed.add(key)
      // The same tool can wait in a second card. The answer covers it too.
      for (const other of link.waiting.values()) if (other.key === key) other.resolve('allow-once')
    }
    dispatch(session, { type: 'tool-status', id: call.callId, status: 'running' })
    return true
  }

  function onToolEvent(session: LiveSession, link: AgentLink, event: AgentToolEvent): void {
    if (link.closed) return
    const { call } = event
    if (event.type === 'started') {
      const serverName = call.source === 'host' ? HOST_DISPLAY_NAME : (link.served.get(call.server)?.name ?? call.server)
      dispatch(session, { type: 'item', item: { kind: 'tool', id: call.callId, serverName, tool: call.tool, args: call.args, status: 'running' } })
      return
    }
    dispatch(session, { type: 'tool-status', id: call.callId, status: event.outcome })
  }

  async function openLink(session: LiveSession, link: AgentLink): Promise<void> {
    await mkdir(workspaceDir, { recursive: true })
    link.endpoint = await startAgentEndpoint({
      gateway,
      hostServer: {
        name: HOST_SERVER_NAME,
        tools: hostTools((card) => {
          if (!link.closed) dispatch(session, { type: 'item', item: { kind: 'artifact', id: newId('artifact'), ...card } })
        })
      },
      authorizeCall: (call) => authorizeCall(session, link, call),
      onToolEvent: (event) => onToolEvent(session, link, event),
      log
    })
    const servers = await link.endpoint.servers()
    const names = new Set(servers.map((server) => server.name))
    for (const connector of await gateway.list()) {
      if (names.has(connector.id)) link.served.set(connector.id, { url: connector.url, name: connector.name })
    }
    const agent = await resolveAgent([...names])
    if (link.closed) return
    const start = { agent, cwd: workspaceDir, mcpServers: servers, env, log }
    const { agentSessionId } = session.record
    link.agent =
      agentSessionId === undefined
        ? await startAgentSession(start)
        : await resumeAgentSession({ ...start, sessionId: agentSessionId, configOptions: configOptionsOf(session.record) }).catch(
            (error: unknown) => {
              throw new ResumeError(describe(error))
            }
          )
    void link.agent.exited.then((exit) => {
      if (link.closed || session.state.status === 'running') return
      log.warn(`agent exited while idle (code ${exit.code}, signal ${exit.signal})`)
      void fail(session, link, 'The agent stopped. Restart the session to continue.')
    })
  }

  function connect(session: LiveSession): AgentLink {
    const link: AgentLink = { served: new Map(), waiting: new Map(), opening: Promise.resolve(), closed: false }
    link.opening = openLink(session, link)
    session.link = link
    return link
  }

  /** Starts the agent of the session on the screen while its messages show. A message that the user sends meanwhile waits for it. */
  function startAgent(session: LiveSession): void {
    const link = connect(session)
    link.opening.catch((error: unknown) => fail(session, link, describeFailure(error)))
  }

  function runTurn(session: LiveSession, text: string): Promise<void> {
    return track(turn(session, text))
  }

  async function turn(session: LiveSession, text: string): Promise<void> {
    session.stopRequested = false
    const link = session.link ?? connect(session)
    dispatch(session, { type: 'status', status: link.agent ? 'running' : 'starting' })
    try {
      await link.opening
      if (link.closed) return
      if (session.stopRequested || !link.agent) {
        dispatch(session, { type: 'status', status: 'idle' })
        return
      }
      if (session.state.status !== 'running') dispatch(session, { type: 'status', status: 'running' })
      const agent = link.agent
      // Claude Code keeps a session only after its first prompt, so the id of a new agent session reaches the disk
      // right before that prompt. The prompt waits for the write: without the id, a later start would have no memory
      // of this session.
      if (agent.sessionId !== session.record.agentSessionId && !(await updateRecord(session.id, { agentSessionId: agent.sessionId }))) {
        throw new Error('the session no longer exists')
      }
      await agent.prompt(text, (update) => {
        if (link.closed) return
        if (update.type === 'message') {
          session.textId ??= newId('assistant')
          dispatch(session, { type: 'text', id: session.textId, text: update.text })
        } else if (!session.state.thinking) {
          dispatch(session, { type: 'thinking' })
        }
      })
      if (!link.closed) dispatch(session, { type: 'status', status: 'idle' })
    } catch (error) {
      if (link.closed) return
      log.warn(`agent turn failed: ${error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error'}`)
      await fail(session, link, describeFailure(error))
    } finally {
      // The end of a turn writes at once, so a quit right after it loses nothing.
      await session.writer.flush()
      note(session.id, { lastActivityAt: new Date().toISOString(), ...(onScreen !== session.id && { unread: true }) })
      settle(session)
    }
  }

  /** The session in memory, or the stored one. A step of the session, so an earlier copy of it has left memory. */
  async function load(id: string): Promise<LiveSession | { readonly message: string }> {
    const held = live.get(id)
    if (held) return held
    const [record, messages] = await Promise.all([store.read(id), store.readMessages(id)])
    if (!record || (!messages.ok && messages.error === 'not-found')) return { message: 'This session no longer exists.' }
    if (!messages.ok) return { message: 'The messages of this session are damaged and cannot open.' }
    return hold(record, { ...emptyChat, items: endOpenCalls(messages.items), status: record.lastState })
  }

  gateway.onChange(() => {
    const sessions = [...live.values()].filter((session) => session.link?.agent && !session.state.connectorsChanged)
    if (sessions.length === 0) return
    void gateway.list().then(
      (connectors) => {
        const now = new Map(connectors.map((connector) => [connector.id, connector]))
        for (const session of sessions) {
          const link = session.link
          if (!link || link.closed || session.state.connectorsChanged) continue
          const lost = [...link.served].some(([id, served]) => now.get(id)?.url !== served.url)
          const gained = connectors.some((connector) => connector.state === 'connected' && !link.served.has(connector.id))
          if (lost || gained) dispatch(session, { type: 'connectors-changed' })
        }
      },
      () => log.warn('could not read the connector list after a change')
    )
  })

  return {
    async list() {
      return (await store.list()).map(summaryOf)
    },

    async open(id) {
      show(id)
      return step(id, async (): Promise<OpenSessionResult> => {
        const loaded = await load(id)
        if (!('id' in loaded)) return { ok: false, message: loaded.message }
        const session = loaded
        if (onScreen === id && session.record.unread) await updateRecord(id, { unread: false })
        // The user went on to another session while this one loaded or while its mark was written.
        if (onScreen !== id) settle(session)
        else if (!session.link && session.state.status === 'idle' && !session.record.archived) startAgent(session)
        return { ok: true, view: viewOf(session) }
      })
    },

    openNew() {
      show(undefined)
    },

    async create(text) {
      const changes = screenChanges
      const item: ChatItem = { kind: 'user', id: newId('user'), text }
      const record = await store.create([item])
      const session = hold(record, { ...emptyChat, items: [item] })
      emit({ type: 'summary', summary: summarize(record, session.state.status) })
      // "New session" or another session came while the folder was made. This one runs without the screen.
      if (screenChanges === changes) show(record.id)
      void runTurn(session, text)
      return viewOf(session)
    },

    async send(id, text) {
      const started = await step(id, async () => {
        const session = live.get(id)
        if (!session || session.record.archived || session.state.status !== 'idle') return undefined
        dispatch(session, { type: 'item', item: { kind: 'user', id: newId('user'), text } })
        note(id, { lastActivityAt: new Date().toISOString() })
        // The step ends when the turn starts. A later archive or delete sees the busy status and asks for Stop.
        return { turn: runTurn(session, text) }
      })
      await started?.turn
    },

    async stop(id) {
      const session = live.get(id)
      if (!session) return
      session.stopRequested = true
      const link = session.link
      if (!link) return
      denyWaiting(link)
      await link.agent?.cancel()
    },

    restart(id) {
      return step(id, async () => {
        const session = live.get(id)
        if (!session || onScreen !== id || session.state.status !== 'failed' || session.record.archived) return
        await endLink(session)
        // A failure of the new start shows as a new error, and the Restart of that error can try again.
        dispatch(session, { type: 'status', status: 'idle' })
        note(id, { lastState: 'idle' })
        startAgent(session)
      })
    },

    resolveApproval(id, callId, decision) {
      live.get(id)?.link?.waiting.get(callId)?.resolve(decision)
    },

    async rename(id, title) {
      const clean = title.trim().slice(0, MAX_TITLE_LENGTH)
      if (clean === '') return undefined
      const record = await updateRecord(id, { title: clean })
      return record && summaryOf(record)
    },

    async setPinned(id, pinned) {
      const record = await updateRecord(id, { pinned })
      return record && summaryOf(record)
    },

    setArchived(id, archived) {
      return step(id, async (): Promise<ActionResult> => {
        const session = live.get(id)
        if (session && isBusy(session.state.status)) return { ok: false, message: 'Stop the session first.' }
        if (!(await updateRecord(id, { archived }))) return { ok: false, message: 'This session no longer exists.' }
        // An archived session takes no message, so it needs no agent.
        if (archived && session) await endLink(session)
        return { ok: true }
      })
    },

    remove(id) {
      return step(id, async (): Promise<ActionResult> => {
        const session = live.get(id)
        if (session && isBusy(session.state.status)) return { ok: false, message: 'Stop the session first.' }
        if (session) {
          live.delete(id)
          await endLink(session)
          await session.writer.flush()
        }
        await store.remove(id)
        if (onScreen === id) onScreen = undefined
        emit({ type: 'removed', sessionId: id })
        return { ok: true }
      })
    },

    async search(query) {
      return (await store.search(query)).map(({ record, snippet }) => ({ summary: summaryOf(record), ...(snippet !== undefined && { snippet }) }))
    },

    async close() {
      const held = [...live.values()]
      live.clear()
      await Promise.all(held.map((session) => endLink(session)))
      // A turn that ends now still writes its messages and its record.
      while (background.size > 0) await Promise.allSettled([...background])
      await Promise.all(held.map((session) => session.writer.flush()))
    }
  }
}

function configOptionsOf(record: SessionRecord): ConfigOptionValue[] {
  return [
    ...(record.model === undefined ? [] : [{ configId: 'model', value: record.model }]),
    ...(record.effort === undefined ? [] : [{ configId: 'effort', value: record.effort }])
  ]
}

/** A stored session has no agent, so a tool call that waited or ran when the app stopped never ends. */
export function endOpenCalls(items: readonly ChatItem[]): ChatItem[] {
  return items.map((item): ChatItem => {
    if (item.kind !== 'tool') return item
    if (item.status === 'awaiting-approval') return { ...item, status: 'denied' }
    if (item.status === 'running') return { ...item, status: 'failed', message: 'The app stopped before the call ended.' }
    return item
  })
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function describeFailure(error: unknown): string {
  if (error instanceof ResumeError) return `This session cannot continue: the agent could not resume it (${error.message}). Start a new session.`
  if (error instanceof AgentExitedError) {
    const detail = error.exit.code === null ? `signal ${error.exit.signal}` : `exit code ${error.exit.code}`
    return `The agent stopped before it finished (${detail}). Restart the session to continue.`
  }
  if (error instanceof Error) return `The agent could not continue. ${error.message}`
  return 'The agent could not continue.'
}
