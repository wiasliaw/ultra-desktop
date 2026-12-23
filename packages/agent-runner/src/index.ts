export const AGENT_RUNNER_PACKAGE_NAME = '@ultra-desktop/agent-runner'

export type { StopReason } from '@agentclientprotocol/sdk'
export type { AgentExit } from './agent-process.ts'
export {
  AgentExitedError,
  AgentStartError,
  startAgentSession,
  type AgentDefinition,
  type AgentSession,
  type AgentUpdate,
  type Logger,
  type McpServerConfig
} from './session.ts'
