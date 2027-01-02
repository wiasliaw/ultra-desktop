import type { ArtifactEvent, ArtifactListEntry, ArtifactToolResult, OpenArtifactResult, ToolApproval } from './artifacts'
import type { ApprovalDecision } from './chat'
import type { LocalServerEvent } from './local-servers'
import type { OpenSessionResult, SessionEvent, SessionMatch, SessionSummary, SessionView } from './sessions'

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

export interface SessionsApi {
  list(): Promise<readonly SessionSummary[]>
  /** Shows a stored session. The session on the screen before leaves it. */
  open(id: string): Promise<OpenSessionResult>
  /** Shows an empty session. The session on the screen before leaves it. */
  openNew(): Promise<void>
  /** Stores a new session with its first message and sends the message. The new session is on the screen. */
  create(text: string): Promise<SessionView>
  send(id: string, text: string): Promise<void>
  stop(id: string): Promise<void>
  /** Starts the agent of a failed session on the screen again. The agent keeps the memory of the session. */
  restart(id: string): Promise<void>
  resolveApproval(id: string, callId: string, decision: ApprovalDecision): Promise<void>
  rename(id: string, title: string): Promise<SessionSummary | undefined>
  pin(id: string, pinned: boolean): Promise<SessionSummary | undefined>
  archive(id: string): Promise<ActionResult>
  unarchive(id: string): Promise<ActionResult>
  delete(id: string): Promise<ActionResult>
  search(query: string): Promise<readonly SessionMatch[]>
  onEvent(listener: (event: SessionEvent) => void): () => void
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
  readonly sessions: SessionsApi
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
  sessionsList: 'sessions:list',
  sessionsOpen: 'sessions:open',
  sessionsOpenNew: 'sessions:open-new',
  sessionsCreate: 'sessions:create',
  sessionsSend: 'sessions:send',
  sessionsStop: 'sessions:stop',
  sessionsRestart: 'sessions:restart',
  sessionsResolveApproval: 'sessions:resolve-approval',
  sessionsRename: 'sessions:rename',
  sessionsPin: 'sessions:pin',
  sessionsArchive: 'sessions:archive',
  sessionsUnarchive: 'sessions:unarchive',
  sessionsDelete: 'sessions:delete',
  sessionsSearch: 'sessions:search',
  sessionsEvent: 'sessions:event',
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
