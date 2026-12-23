import { describe, expect, it } from 'vitest'
import { claudeCodeDefinition } from './agent-definition'

const options = { claudePath: '/bin/claude', adapterEntry: '/adapter/index.js', nodePath: '/bin/node', systemPrompt: 'Be brief.' }

describe('claudeCodeDefinition', () => {
  it('gives Claude Code no built-in tool and none of the settings of the user', () => {
    const definition = claudeCodeDefinition({ ...options, serverNames: [] })

    expect(definition.sessionMeta).toMatchObject({ claudeCode: { options: { tools: [], settingSources: [], strictMcpConfig: true } } })
  })

  // Without a rule for a server, Claude Code in its default permission mode
  // asks before each tool of that server, and the app refuses every such
  // request: no connector tool runs.
  it('allows the tools of each MCP server that the session gets, and nothing else', () => {
    const definition = claudeCodeDefinition({ ...options, serverNames: ['notes', 'ultra', 'my server.v2'] })

    expect(definition.sessionMeta).toMatchObject({
      claudeCode: { options: { allowedTools: ['mcp__notes', 'mcp__ultra', 'mcp__my_server_v2'] } }
    })
  })
})
