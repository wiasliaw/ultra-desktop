import type { ArtifactEvent, ArtifactListEntry, ArtifactToolResult, OpenArtifactResult, ToolApproval } from './artifacts'
import type { ApprovalDecision, ChatEvent, ChatState } from './chat'
import type { LocalServerEvent } from './local-servers'

export type ClaudeStatus = 'not-installed' | 'logged-out' | 'ready'

export interface ConnectorView {
  readonly id: string
  readonly name: string
  readonly url: string
  readonly state: 'connected' | 'authorizing' | 'needs_reauth'
}

export type ActionResult = { readonly ok: true } | { readonly ok: false; readonly message: string }

export interface ConnectorsApi {
  list(): Promise<readonly ConnectorView[]>
  add(url: string): Promise<ActionResult>
  cancelAdd(): Promise<void>
  reconnect(id: string): Promise<ActionResult>
  remove(id: string): Promise<void>
  onChange(listener: (connectors: readonly ConnectorView[]) => void): () => void
}

export interface ChatApi {
  getState(): Promise<ChatState>
  send(text: string): Promise<void>
  stop(): Promise<void>
  reset(): Promise<void>
  resolveApproval(callId: string, decision: ApprovalDecision): Promise<void>
  onEvent(listener: (event: ChatEvent) => void): () => void
}

export interface ArtifactsApi {
  list(): Promise<readonly ArtifactListEntry[]>
  open(id: string): Promise<OpenArtifactResult>
  approve(id: string, version: string, shown: readonly ToolApproval[]): Promise<OpenArtifactResult>
  remove(id: string): Promise<void>
  callTool(id: string, connector: string, tool: string, args: unknown): Promise<ArtifactToolResult>
  onEvent(listener: (event: ArtifactEvent) => void): () => void
}

export interface LocalServersApi {
  onEvent(listener: (event: LocalServerEvent) => void): () => void
}

export interface UltraApi {
  checkClaudeStatus(): Promise<ClaudeStatus>
  copyText(text: string): Promise<void>
  readonly connectors: ConnectorsApi
  readonly chat: ChatApi
  readonly artifacts: ArtifactsApi
  readonly localServers: LocalServersApi
}

export const IpcChannel = {
  checkClaudeStatus: 'claude-code:check-status',
  copyText: 'clipboard:write-text',
  connectorsList: 'connectors:list',
  connectorsAdd: 'connectors:add',
  connectorsCancelAdd: 'connectors:cancel-add',
  connectorsReconnect: 'connectors:reconnect',
  connectorsRemove: 'connectors:remove',
  connectorsChanged: 'connectors:changed',
  chatGetState: 'chat:get-state',
  chatSend: 'chat:send',
  chatStop: 'chat:stop',
  chatReset: 'chat:reset',
  chatResolveApproval: 'chat:resolve-approval',
  chatEvent: 'chat:event',
  artifactsList: 'artifacts:list',
  artifactsOpen: 'artifacts:open',
  artifactsApprove: 'artifacts:approve',
  artifactsRemove: 'artifacts:remove',
  artifactsCallTool: 'artifacts:call-tool',
  artifactsEvent: 'artifacts:event',
  localServersEvent: 'local-servers:event'
} as const

declare global {
  interface Window {
    ultra: UltraApi
  }
}
