export const GATEWAY_PACKAGE_NAME = '@ultra-desktop/mcp-gateway'

export { startAgentEndpoint } from './agent-endpoint.ts'
export type { AgentEndpoint, AgentMcpServer, AgentToolCall, AgentToolEvent, HostTool } from './agent-endpoint.ts'
export { connectorId } from './connector-id.ts'
export { createMcpGateway } from './gateway.ts'
export type { SecretStore } from './secret-store.ts'
export type {
  AddConnectorError,
  AddConnectorResult,
  ConnectError,
  Connector,
  ConnectorListStore,
  ConnectorState,
  ConnectorStatus,
  ConnectResult,
  GatewayError,
  GatewayResult,
  Logger,
  McpGateway,
  ToolAnnotations,
  ToolInfo,
  ToolResult
} from './types.ts'
export { parseServerUrl } from './urls.ts'
