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
  readonly resolveAgent: () => Promise<AgentDefinition>
  readonly workspaceDir: string
  readonly env: NodeJS.ProcessEnv
  readonly log: Logger
  readonly emit: (event: ChatEvent) => void
}

export interface ChatService {
  getState(): ChatState
  send(text: string): Promise<void>
  stop(): Promise<void>
  reset(): Promise<void>
  resolveApproval(callId: string, decision: ApprovalDecision): void
  addItem(item: ChatItem): void
  nextId(prefix: string): string
}

interface Live {
  readonly session: AgentSession
  readonly endpoint: AgentEndpoint
  readonly connectorIds: readonly string[]
  readonly serverNames: ReadonlyMap<string, string>
  readonly allowedForChat: Set<string>
}

export function createChatService(options: ChatServiceOptions): ChatService {
  const { gateway, hostTools, resolveAgent, workspaceDir, env, log, emit } = options
  let state = emptyChat
  let live: Live | undefined
  let generation = 0
  let counter = 0
  let textId: string | undefined
  const approvals = new Map<string, (decision: ApprovalDecision) => void>()

  const status = (): ChatStatus => state.status
  const nextId = (prefix: string) => `${prefix}-${++counter}`

  function dispatch(event: ChatEvent): void {
    if (event.type === 'item' || event.type === 'reset') textId = undefined
    state = reduceChat(state, event)
    emit(event)
  }

  function denyPendingApprovals(): void {
    for (const resolve of approvals.values()) resolve('deny')
    approvals.clear()
  }

  async function teardown(): Promise<void> {
    const current = live
    live = undefined
    denyPendingApprovals()
    if (!current) return
    await Promise.allSettled([current.session.close(), current.endpoint.close()])
  }

  async function fail(message: string): Promise<void> {
    dispatch({ type: 'item', item: { kind: 'error', id: nextId('error'), message } })
    dispatch({ type: 'status', status: 'failed' })
    await teardown()
  }

  async function authorizeCall(call: AgentToolCall): Promise<boolean> {
    const current = live
    if (!current) return false
    if (call.source === 'host' || call.info?.annotations?.readOnlyHint === true) return true
    const key = `${call.server}\n${call.tool}`
    if (current.allowedForChat.has(key)) return true
    dispatch({ type: 'tool-status', id: call.callId, status: 'awaiting-approval' })
    const decision = await new Promise<ApprovalDecision>((resolve) => approvals.set(call.callId, resolve))
    approvals.delete(call.callId)
    if (decision === 'deny') return false
    if (decision === 'allow-chat') current.allowedForChat.add(key)
    dispatch({ type: 'tool-status', id: call.callId, status: 'running' })
    return true
  }

  function onToolEvent(event: AgentToolEvent): void {
    const { call } = event
    if (event.type === 'started') {
      const serverName = call.source === 'host' ? HOST_DISPLAY_NAME : (live?.serverNames.get(call.server) ?? call.server)
      dispatch({
        type: 'item',
        item: { kind: 'tool', id: call.callId, serverName, tool: call.tool, args: call.args, status: 'running' }
      })
      return
    }
    dispatch({ type: 'tool-status', id: call.callId, status: event.outcome })
  }

  async function start(startGeneration: number): Promise<Live | undefined> {
    const agent = await resolveAgent()
    await mkdir(workspaceDir, { recursive: true })
    const endpoint = await startAgentEndpoint({
      gateway,
      hostServer: { name: HOST_SERVER_NAME, tools: hostTools },
      authorizeCall,
      onToolEvent,
      log
    })
    try {
      const connectors = (await gateway.list()).filter((connector) => connector.state === 'connected')
      const session = await startAgentSession({ agent, cwd: workspaceDir, mcpServers: await endpoint.servers(), env, log })
      const started: Live = {
        session,
        endpoint,
        connectorIds: connectors.map((connector) => connector.id).sort(),
        serverNames: new Map(connectors.map((connector) => [connector.id, connector.name])),
        allowedForChat: new Set()
      }
      if (startGeneration !== generation) {
        await Promise.allSettled([session.close(), endpoint.close()])
        return undefined
      }
      live = started
      void session.exited.then((exit) => {
        if (live !== started || state.status === 'running') return
        log.warn(`agent exited while idle (code ${exit.code}, signal ${exit.signal})`)
        void fail('The agent stopped. Restart the conversation to continue.')
      })
      return started
    } catch (error) {
      await endpoint.close()
      throw error
    }
  }

  gateway.onChange(() => {
    const current = live
    if (!current || state.connectorsChanged) return
    void gateway.list().then((connectors) => {
      if (live !== current || state.connectorsChanged) return
      const ids = connectors.filter((connector) => connector.state === 'connected').map((connector) => connector.id).sort()
      if (ids.join('\n') !== current.connectorIds.join('\n')) dispatch({ type: 'connectors-changed' })
    })
  })

  return {
    getState: () => state,
    nextId,
    addItem: (item) => dispatch({ type: 'item', item }),

    async send(text) {
      if (state.status !== 'idle') return
      const sendGeneration = generation
      dispatch({ type: 'item', item: { kind: 'user', id: nextId('user'), text } })
      dispatch({ type: 'status', status: live ? 'running' : 'starting' })
      try {
        const current = live ?? (await start(sendGeneration))
        if (!current || sendGeneration !== generation) return
        if (status() !== 'running') dispatch({ type: 'status', status: 'running' })
        await current.session.prompt(text, (update) => {
          if (sendGeneration !== generation) return
          if (update.type === 'message') {
            textId ??= nextId('assistant')
            dispatch({ type: 'text', id: textId, text: update.text })
          } else if (!state.thinking) {
            dispatch({ type: 'thinking' })
          }
        })
        if (sendGeneration === generation) dispatch({ type: 'status', status: 'idle' })
      } catch (error) {
        if (sendGeneration !== generation) return
        log.warn(`agent turn failed: ${error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error'}`)
        await fail(describeFailure(error))
      }
    },

    async stop() {
      denyPendingApprovals()
      await live?.session.cancel()
    },

    async reset() {
      generation += 1
      await teardown()
      dispatch({ type: 'reset' })
    },

    resolveApproval(callId, decision) {
      approvals.get(callId)?.(decision)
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
