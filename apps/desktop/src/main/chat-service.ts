import {
  AgentExitedError,
  startAgentSession,
  type AgentDefinition,
  type AgentSession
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
import { mkdir } from 'node:fs/promises'
import { emptyChat, reduceChat, type ApprovalDecision, type ChatEvent, type ChatItem, type ChatState, type ChatStatus } from '../shared/chat'

export const HOST_SERVER_NAME = 'ultra'
const HOST_DISPLAY_NAME = 'Ultra Desktop'

export interface ChatServiceOptions {
  readonly gateway: McpGateway
  readonly hostTools: readonly HostTool[]
  /** The agent to start, given the names of the MCP servers that it gets. */
  readonly resolveAgent: (serverNames: readonly string[]) => Promise<AgentDefinition>
  readonly workspaceDir: string
  readonly env: NodeJS.ProcessEnv
  readonly log: Logger
  readonly emit: (event: ChatEvent) => void
}

export interface ChatService {
  getState(): ChatState
  send(text: string): Promise<void>
  stop(): Promise<void>
  /** Ends the conversation and stops its agent, also one that still starts. */
  reset(): Promise<void>
  resolveApproval(callId: string, decision: ApprovalDecision): void
  addItem(item: ChatItem): void
  nextId(prefix: string): string
}

interface PendingApproval {
  readonly key: string
  readonly resolve: (decision: ApprovalDecision) => void
}

/** One conversation with one agent process. Everything that a conversation allows or knows ends with it. */
interface Conversation {
  /** The connectors that the agent got when it started, by connector id. */
  readonly served: Map<string, { readonly url: string; readonly name: string }>
  readonly allowedForChat: Set<string>
  readonly approvals: Map<string, PendingApproval>
  opening: Promise<void>
  endpoint?: AgentEndpoint
  session?: AgentSession
  closed: boolean
}

export function createChatService(options: ChatServiceOptions): ChatService {
  const { gateway, hostTools, resolveAgent, workspaceDir, env, log, emit } = options
  let state = emptyChat
  let conversation: Conversation | undefined
  // Conversations whose agent still stops. A reset waits for all of them, so the app never quits before an agent is gone.
  const closing = new Set<Promise<void>>()
  let stopRequested = false
  let counter = 0
  let textId: string | undefined

  const status = (): ChatStatus => state.status
  const nextId = (prefix: string) => `${prefix}-${++counter}`

  function dispatch(event: ChatEvent): void {
    if (event.type === 'item' || event.type === 'reset') textId = undefined
    state = reduceChat(state, event)
    emit(event)
  }

  function denyPendingApprovals(current: Conversation): void {
    for (const approval of current.approvals.values()) approval.resolve('deny')
    current.approvals.clear()
  }

  /** Marks the conversation as over at once, then stops its agent, also when that agent still starts. */
  async function close(current: Conversation): Promise<void> {
    current.closed = true
    if (conversation === current) conversation = undefined
    denyPendingApprovals(current)
    const stopped = current.opening
      .catch(() => undefined)
      .then(() => Promise.allSettled([current.session?.close(), current.endpoint?.close()]))
      .then(() => undefined)
    closing.add(stopped)
    await stopped.finally(() => closing.delete(stopped))
  }

  async function fail(current: Conversation, message: string): Promise<void> {
    if (current.closed) return
    dispatch({ type: 'item', item: { kind: 'error', id: nextId('error'), message } })
    dispatch({ type: 'status', status: 'failed' })
    await close(current)
  }

  async function authorizeCall(current: Conversation, call: AgentToolCall): Promise<boolean> {
    if (current.closed) return false
    if (call.source === 'host') return true
    // A conversation talks only to the servers that it started with. When the
    // user removed a connector and another server now has its id, that server
    // gets no call and inherits no approval.
    const served = current.served.get(call.server)
    if (!served) return false
    const now = (await gateway.list()).find((connector) => connector.id === call.server)
    if (current.closed || now?.url !== served.url) return false
    if (call.info?.annotations?.readOnlyHint === true) return true
    const key = `${served.url}\n${call.tool}`
    if (current.allowedForChat.has(key)) return true
    dispatch({ type: 'tool-status', id: call.callId, status: 'awaiting-approval' })
    const decision = await new Promise<ApprovalDecision>((resolve) => current.approvals.set(call.callId, { key, resolve }))
    current.approvals.delete(call.callId)
    if (current.closed || decision === 'deny') return false
    if (decision === 'allow-chat') {
      current.allowedForChat.add(key)
      // The same tool can wait in a second card. The answer covers it too.
      for (const other of current.approvals.values()) if (other.key === key) other.resolve('allow-once')
    }
    dispatch({ type: 'tool-status', id: call.callId, status: 'running' })
    return true
  }

  function onToolEvent(current: Conversation, event: AgentToolEvent): void {
    if (current.closed) return
    const { call } = event
    if (event.type === 'started') {
      const serverName = call.source === 'host' ? HOST_DISPLAY_NAME : (current.served.get(call.server)?.name ?? call.server)
      dispatch({
        type: 'item',
        item: { kind: 'tool', id: call.callId, serverName, tool: call.tool, args: call.args, status: 'running' }
      })
      return
    }
    dispatch({ type: 'tool-status', id: call.callId, status: event.outcome })
  }

  async function open(current: Conversation): Promise<void> {
    await mkdir(workspaceDir, { recursive: true })
    current.endpoint = await startAgentEndpoint({
      gateway,
      hostServer: { name: HOST_SERVER_NAME, tools: hostTools },
      authorizeCall: (call) => authorizeCall(current, call),
      onToolEvent: (event) => onToolEvent(current, event),
      log
    })
    const servers = await current.endpoint.servers()
    const names = new Set(servers.map((server) => server.name))
    for (const connector of await gateway.list()) {
      if (names.has(connector.id)) current.served.set(connector.id, { url: connector.url, name: connector.name })
    }
    const agent = await resolveAgent([...names])
    if (current.closed) return
    const session = await startAgentSession({ agent, cwd: workspaceDir, mcpServers: servers, env, log })
    current.session = session
    void session.exited.then((exit) => {
      if (current.closed || state.status === 'running') return
      log.warn(`agent exited while idle (code ${exit.code}, signal ${exit.signal})`)
      void fail(current, 'The agent stopped. Restart the conversation to continue.')
    })
  }

  function begin(): Conversation {
    const current: Conversation = {
      served: new Map(),
      allowedForChat: new Set(),
      approvals: new Map(),
      opening: Promise.resolve(),
      closed: false
    }
    current.opening = open(current)
    conversation = current
    return current
  }

  gateway.onChange(() => {
    const current = conversation
    if (!current?.session || state.connectorsChanged) return
    void gateway.list().then(
      (connectors) => {
        if (current.closed || state.connectorsChanged) return
        const now = new Map(connectors.map((connector) => [connector.id, connector]))
        const lost = [...current.served].some(([id, served]) => now.get(id)?.url !== served.url)
        const gained = connectors.some((connector) => connector.state === 'connected' && !current.served.has(connector.id))
        if (lost || gained) dispatch({ type: 'connectors-changed' })
      },
      () => log.warn('could not read the connector list after a change')
    )
  })

  return {
    getState: () => state,
    nextId,
    addItem: (item) => dispatch({ type: 'item', item }),

    async send(text) {
      if (state.status !== 'idle') return
      stopRequested = false
      dispatch({ type: 'item', item: { kind: 'user', id: nextId('user'), text } })
      dispatch({ type: 'status', status: conversation?.session ? 'running' : 'starting' })
      const current = conversation ?? begin()
      try {
        await current.opening
        if (current.closed) return
        if (stopRequested || !current.session) {
          dispatch({ type: 'status', status: 'idle' })
          return
        }
        if (status() !== 'running') dispatch({ type: 'status', status: 'running' })
        await current.session.prompt(text, (update) => {
          if (current.closed) return
          if (update.type === 'message') {
            textId ??= nextId('assistant')
            dispatch({ type: 'text', id: textId, text: update.text })
          } else if (!state.thinking) {
            dispatch({ type: 'thinking' })
          }
        })
        if (!current.closed) dispatch({ type: 'status', status: 'idle' })
      } catch (error) {
        if (current.closed) return
        log.warn(`agent turn failed: ${error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error'}`)
        await fail(current, describeFailure(error))
      }
    },

    async stop() {
      stopRequested = true
      const current = conversation
      if (!current) return
      denyPendingApprovals(current)
      await current.session?.cancel()
    },

    async reset() {
      const current = conversation
      // The conversation is over for the user at once. Its agent stops after that.
      if (current) {
        current.closed = true
        conversation = undefined
        denyPendingApprovals(current)
      }
      dispatch({ type: 'reset' })
      if (current) void close(current)
      await Promise.all(closing)
    },

    resolveApproval(callId, decision) {
      conversation?.approvals.get(callId)?.resolve(decision)
    }
  }
}

function describeFailure(error: unknown): string {
  if (error instanceof AgentExitedError) {
    const detail = error.exit.code === null ? `signal ${error.exit.signal}` : `exit code ${error.exit.code}`
    return `The agent stopped before it finished (${detail}). Restart the conversation to continue.`
  }
  if (error instanceof Error) return `The agent could not continue. ${error.message}`
  return 'The agent could not continue.'
}
