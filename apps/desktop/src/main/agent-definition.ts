import type { AgentDefinition } from '@ultra-desktop/agent-runner'
import { access, constants, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { delimiter, dirname, join } from 'node:path'
import { z } from 'zod'
import { claudeSearchPath } from './claude-code'

const AgentDefinitionSchema = z.object({
  id: z.string().min(1),
  command: z.string().min(1),
  args: z.array(z.string()),
  env: z.record(z.string(), z.string()),
  sessionMeta: z.record(z.string(), z.unknown()).optional()
})

const ADAPTER_PACKAGE = '@agentclientprotocol/claude-agent-acp'

export async function resolveAgentDefinition(env: NodeJS.ProcessEnv, systemPrompt: string, serverNames: readonly string[]): Promise<AgentDefinition> {
  const override = env.ULTRA_AGENT_DEFINITION
  if (override) return AgentDefinitionSchema.parse(JSON.parse(await readFile(override, 'utf8')))
  return claudeCodeDefinition({
    claudePath: await findClaude(env),
    adapterEntry: await adapterEntryPath(),
    nodePath: process.execPath,
    systemPrompt,
    serverNames
  })
}

export function claudeCodeDefinition(options: {
  claudePath: string
  adapterEntry: string
  nodePath: string
  systemPrompt: string
  /** The names of the MCP servers that the session gets. */
  serverNames: readonly string[]
}): AgentDefinition {
  return {
    id: 'claude-code',
    command: options.nodePath,
    args: [options.adapterEntry],
    env: { ELECTRON_RUN_AS_NODE: '1', CLAUDE_CODE_EXECUTABLE: options.claudePath },
    sessionMeta: {
      systemPrompt: { append: options.systemPrompt },
      claudeCode: {
        options: {
          // No built-in tool, and no settings of the user that add one.
          tools: [],
          settingSources: [],
          strictMcpConfig: true,
          // Claude Code asks for permission before an MCP tool unless its
          // permission mode says otherwise, and the app refuses every such
          // request. The app decides about each call itself, at its MCP
          // endpoint, so every tool of the servers that it passes is allowed
          // here. Without this list no connector tool runs in the default mode.
          allowedTools: options.serverNames.map(claudeCodeServerRule)
        }
      }
    }
  }
}

/** The Claude Code permission rule for every tool of one MCP server. Claude Code replaces other characters in a server name with an underscore. */
function claudeCodeServerRule(serverName: string): string {
  return `mcp__${serverName.replace(/[^a-zA-Z0-9_-]/g, '_')}`
}

async function adapterEntryPath(): Promise<string> {
  const require = createRequire(import.meta.url)
  const manifestPath = require.resolve(`${ADAPTER_PACKAGE}/package.json`)
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { bin?: string | Record<string, string> }
  const bin = typeof manifest.bin === 'string' ? manifest.bin : Object.values(manifest.bin ?? {})[0]
  if (!bin) throw new Error(`${ADAPTER_PACKAGE} declares no executable`)
  return join(dirname(manifestPath), bin)
}

export async function findClaude(env: NodeJS.ProcessEnv): Promise<string> {
  for (const dir of claudeSearchPath(env).split(delimiter)) {
    const candidate = join(dir, 'claude')
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch {
      continue
    }
  }
  throw new Error('Claude Code is not installed')
}
