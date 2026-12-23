import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node'
import { Server } from '@modelcontextprotocol/server'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, it, onTestFinished } from 'vitest'
import { createFixture } from './testing/gateway-fixture.ts'

const TOOL_RESULT = {
  content: [{ type: 'text' as const, text: 'done' }],
  structuredContent: { count: 'not a number' },
  _meta: { 'example.com/trace': 'abc' }
}

async function startServerWithSessions() {
  const sessions = new Map<string, NodeStreamableHTTPServerTransport>()
  const requests: string[] = []
  let toolCalls = 0

  async function openTransport() {
    const transport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (id) => {
        sessions.set(id, transport)
      }
    })
    const server = new Server({ name: 'sessions', version: '0.0.0' }, { capabilities: { tools: {} } })
    server.setRequestHandler('tools/list', () => ({
      tools: [
        {
          name: 'count',
          inputSchema: { type: 'object' as const },
          outputSchema: { type: 'object' as const, properties: { count: { type: 'number' } } }
        }
      ]
    }))
    server.setRequestHandler('tools/call', () => {
      toolCalls += 1
      return TOOL_RESULT
    })
    await server.connect(transport)
    return transport
  }

  const httpServer = createServer((request, response) => {
    void (async () => {
      const sessionId = request.headers['mcp-session-id']
      requests.push(`${request.method} ${sessionId === undefined ? 'new' : 'session'}`)
      const transport = sessionId === undefined ? await openTransport() : sessions.get(String(sessionId))
      if (transport) await transport.handleRequest(request, response)
      else response.writeHead(404).end()
    })()
  })
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
  onTestFinished(() => {
    httpServer.close()
    httpServer.closeAllConnections()
  })
  return {
    url: `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/mcp`,
    sessions,
    requests,
    toolCalls: () => toolCalls
  }
}

it('reuses one session, opens no idle stream, and opens a new session when the server forgets it', async () => {
  const { gateway } = createFixture()
  const server = await startServerWithSessions()
  expect(await gateway.add(server.url)).toMatchObject({ ok: true })
  await gateway.callTool('sessions', 'count', {})
  await gateway.callTool('sessions', 'count', {})
  expect(server.sessions.size).toBe(2)

  server.sessions.clear()

  expect(await gateway.callTool('sessions', 'count', {})).toMatchObject({ ok: true })
  expect(server.sessions.size).toBe(1)
  expect(server.toolCalls()).toBe(3)
  expect(server.requests.filter((request) => request.startsWith('GET'))).toEqual([])
})

it('returns the tool result unchanged, also when it does not match the output schema', async () => {
  const { gateway } = createFixture()
  const server = await startServerWithSessions()
  await gateway.add(server.url)
  await gateway.listTools('sessions')

  expect(await gateway.callTool('sessions', 'count', {})).toEqual({ ok: true, value: TOOL_RESULT })
})
