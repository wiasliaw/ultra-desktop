import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node'
import { Server } from '@modelcontextprotocol/server'
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { Credentials } from './credentials.ts'
import { createFixture } from './testing/gateway-fixture.ts'
import { listen } from './testing/listen.ts'
import { createUpstream } from './upstream.ts'

const TOOL_RESULT = {
  content: [{ type: 'text' as const, text: 'done' }],
  structuredContent: { count: 'not a number' },
  _meta: { 'example.com/trace': 'abc' }
}

async function startServerWithSessions() {
  const sessions = new Map<string, NodeStreamableHTTPServerTransport>()
  const requests: string[] = []
  const nextAnswer: { initializeError?: string } = {}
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

  const url = await listen((request, response) => {
    void (async () => {
      const sessionId = request.headers['mcp-session-id']
      requests.push(`${request.method} ${sessionId === undefined ? 'new' : 'session'}`)
      if (nextAnswer.initializeError) {
        const { id } = (await new Response(ReadableStream.from(request)).json()) as { id: number }
        const error = { code: -32603, message: nextAnswer.initializeError }
        nextAnswer.initializeError = undefined
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, error }))
        return
      }
      const transport = sessionId === undefined ? await openTransport() : sessions.get(String(sessionId))
      if (transport) await transport.handleRequest(request, response)
      else response.writeHead(404).end()
    })()
  })
  return { url, sessions, requests, nextAnswer, toolCalls: () => toolCalls }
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

it('opens a new session after the server answered initialize with a JSON-RPC error', async () => {
  const { gateway } = createFixture()
  const server = await startServerWithSessions()
  await gateway.add(server.url)
  server.nextAnswer.initializeError = 'Server is starting, try again'

  expect(await gateway.listTools('sessions')).toMatchObject({
    ok: false,
    error: { kind: 'upstream_failed', message: expect.stringContaining('Server is starting') }
  })

  expect(await gateway.listTools('sessions')).toMatchObject({ ok: true })
  expect(await gateway.callTool('sessions', 'count', {})).toMatchObject({ ok: true })
})

describe('after dispose', () => {
  async function disposedUpstream() {
    const { log } = createFixture()
    const { url, requests } = await startServerWithSessions()
    const saved: Credentials[] = []
    const upstream = createUpstream({
      connector: { id: 'sessions', name: 'Sessions', url },
      credentials: {
        load: async () => undefined,
        save: async (credentials) => {
          saved.push(credentials)
        },
        clear: async () => {}
      },
      now: Date.now,
      log,
      onStateChange: () => {}
    })
    await upstream.dispose()
    return { upstream, url, requests, saved }
  }

  it('sends no request', async () => {
    const { upstream, requests } = await disposedUpstream()

    expect(await upstream.callTool('count', {})).toMatchObject({ ok: false, error: { kind: 'unknown_connector' } })

    expect(requests).toEqual([])
  })

  it('stores no credentials of a sign-in that ends later', async () => {
    const { upstream, url, saved } = await disposedUpstream()
    const credentials: Credentials = {
      serverUrl: url,
      client: { client_id: 'client' },
      tokens: { access_token: 'late', token_type: 'Bearer' },
      authorizationServerUrl: url
    }

    await expect(upstream.resume(credentials, new AbortController().signal)).rejects.toThrow('removed')

    expect(saved).toEqual([])
  })
})
