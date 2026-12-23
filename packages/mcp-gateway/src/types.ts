import type { CallToolResult } from '@modelcontextprotocol/client'

export type { CallToolResult as ToolResult } from '@modelcontextprotocol/client'

export interface Logger {
  info(message: string): void
  warn(message: string): void
}

export interface Connector {
  readonly id: string
  readonly name: string
  readonly url: string
}

export type ConnectorState = 'connected' | 'authorizing' | 'needs_reauth'

export interface ConnectorStatus extends Connector {
  readonly state: ConnectorState
}

export interface ConnectorListStore {
  load(): Promise<readonly Connector[]>
  save(connectors: readonly Connector[]): Promise<void>
}

export type ConnectError = 'cancelled' | 'timed_out' | 'denied' | 'failed'

export type AddConnectorError = 'invalid_url' | 'duplicate' | 'unreachable' | ConnectError

export type AddConnectorResult =
  | { readonly ok: true; readonly connector: Connector }
  | { readonly ok: false; readonly error: AddConnectorError; readonly message: string }

export type ConnectResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: ConnectError; readonly message: string }

export interface ToolAnnotations {
  readonly title?: string
  readonly readOnlyHint?: boolean
  readonly destructiveHint?: boolean
  readonly idempotentHint?: boolean
  readonly openWorldHint?: boolean
}

export interface ToolInfo {
  readonly name: string
  readonly title?: string
  readonly description?: string
  readonly inputSchema: Readonly<Record<string, unknown>>
  readonly annotations?: ToolAnnotations
}

export type GatewayError = {
  readonly kind: 'unknown_connector' | 'needs_reauth' | 'upstream_failed'
  readonly message: string
}

export type GatewayResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: GatewayError }

export interface McpGateway {
  list(): Promise<readonly ConnectorStatus[]>
  add(url: string, options?: { readonly signal?: AbortSignal }): Promise<AddConnectorResult>
  reconnect(id: string, options?: { readonly signal?: AbortSignal }): Promise<ConnectResult>
  remove(id: string): Promise<void>
  listTools(id: string): Promise<GatewayResult<readonly ToolInfo[]>>
  callTool(id: string, tool: string, args: Readonly<Record<string, unknown>>): Promise<GatewayResult<CallToolResult>>
  onChange(listener: () => void): () => void
}
