export const GATEWAY_PACKAGE_NAME = '@ultra-desktop/mcp-gateway'

export { createMcpGateway } from './gateway.ts'
export type {
  ConnectError,
  ConnectorDefinition,
  ConnectorState,
  ConnectResult,
  Logger,
  McpGateway,
  McpGatewayOptions
} from './gateway.ts'
export type { SecretStore } from './secret-store.ts'
