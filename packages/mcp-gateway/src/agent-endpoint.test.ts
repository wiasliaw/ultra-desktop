import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { request } from 'node:http'
import { Server as NetServer } from 'node:net'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  startAgentEndpoint,
  type AgentMcpServer,
  type AgentToolCall,
  type AgentToolEvent,
  type HostTool,
  type McpGateway,
  type ToolResult
} from './index.ts'
import { addConnector, createFixture } from './testing/gateway-fixture.ts'
import { acceptsConnections } from './testing/listen.ts'

const greet: HostTool = {
  name: 'greet',
  title: 'Greet',
  description: 'Greet a person',
  inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  annotations: { readOnlyHint: true },
  handler: async ({ name }) => {
    if (typeof name !== 'string') throw new Error('name must be a string')
    return { content: [{ type: 'text', text: `Hello ${name}` }] }
  }
}

async function setup(authorizeCall?: (call: AgentToolCall) => Promise<boolean>) {
  const fixture = createFixture()
  const { gateway, log, record, bearerTokens, startServer } = fixture
  const notes = await startServer('Notes', { title: 'Team Notes' })
  const tasks = await startServer('Tasks', { tools: [{ name: 'create_task', readOnly: false }] })
  await addConnector(gateway, notes)
  await addConnector(gateway, tasks)
  const events: AgentToolEvent[] = []
  const endpoint = await startAgentEndpoint({
    gateway,
    hostServer: { name: 'ultra', tools: [greet] },
    authorizeCall,
    onToolEvent: (event) => {
      events.push(event)
      record(event)
    },
    log
  })
  onTestFinished(() => endpoint.close())
  const servers = await endpoint.servers()
  bearerTokens.push(bearerOf(servers[0]!))

  const connect = (name: string) => connectAgent(servers.find((server) => server.name === name)!)

  async function call(server: string, tool: string, args: Record<string, unknown>) {
    const client = await connect(server)
    const result = await client.callTool({ name: tool, arguments: args })
    record(result)
    return result
  }

  return { ...fixture, notes, tasks, endpoint, servers, events, connect, call }
}

async function connectAgent(server: AgentMcpServer): Promise<Client> {
  const client = new Client({ name: 'test-agent', version: '0.0.0' })
  const headers = Object.fromEntries(server.headers.map((header) => [header.name, header.value]))
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers } }))
  onTestFinished(() => client.close())
  return client
}

function bearerOf(server: AgentMcpServer): string {
  return server.headers[0]!.value.replace('Bearer ', '')
}

function textOf(result: { content: readonly unknown[] }): string {
  return (result.content[0] as { text: string }).text
}

function summary(events: readonly AgentToolEvent[]) {
  return events.map((event) => [event.type, event.call.server, event.call.tool, ...(event.type === 'finished' ? [event.outcome] : [])])
}

const approve = async () => true

describe('servers', () => {
  it('lists the host server first and then each connected connector', async () => {
    const { endpoint, gateway, notes } = await setup()
    const names = async () => (await endpoint.servers()).map(({ name }) => name)
    expect(await names()).toEqual(['ultra', 'notes', 'tasks'])

    notes.rejectRefresh = true
    notes.failNextMcpRequests(1)
    await gateway.listTools('notes')
    expect(await names()).toEqual(['ultra', 'tasks'])

    await gateway.remove('tasks')
    expect(await names()).toEqual(['ultra'])
  })
})

it('does not start when a connector has the name of the host server', async () => {
  const { gateway, startServer, log } = createFixture()
  await addConnector(gateway, await startServer('Ultra'))

  await expect(startAgentEndpoint({ gateway, hostServer: { name: 'ultra', tools: [] }, log })).rejects.toThrow(
    'The connector id "ultra" is reserved for the host server.'
  )
})

describe('access', () => {
  async function post(url: string, headers: Record<string, string>): Promise<number | undefined> {
    return new Promise((resolve, reject) => {
      const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
      const outgoing = request(
        url,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }
        },
        (response) => {
          response.resume()
          resolve(response.statusCode)
        }
      )
      outgoing.on('error', reject)
      outgoing.end(body)
    })
  }

  it('needs the bearer token on every route', async () => {
    const { servers } = await setup(approve)
    for (const server of servers) {
      const token = bearerOf(server)
      expect(await post(server.url, {})).toBe(401)
      expect(await post(server.url, { authorization: `Bearer ${'x'.repeat(token.length)}` })).toBe(401)
      expect(await post(server.url, { authorization: `Bearer ${token.slice(0, -1)}` })).toBe(401)
      expect(await post(server.url, { authorization: `Bearer ${token}` })).toBe(200)
    }
  })

  it('rejects a request with a foreign Host header', async () => {
    const { servers } = await setup(approve)
    const { url, headers } = servers[0]!
    const authorization = headers[0]!.value
    const { port } = new URL(url)
    for (const host of ['attacker.example', `attacker.example:${port}`, `localhost:${port}`, '127.0.0.1:1']) {
      expect(await post(url, { authorization, host })).toBe(403)
    }
  })

  it('answers 404 for an unknown server name', async () => {
    const { servers } = await setup(approve)
    const { url, headers } = servers[0]!
    const authorization = headers[0]!.value
    expect(await post(url.replace('/mcp/ultra', '/mcp/nope'), { authorization })).toBe(404)
    expect(await post(url.replace('/mcp/ultra', '/'), { authorization })).toBe(404)
  })

  it('listens on 127.0.0.1 only and uses a new token for each endpoint', async () => {
    const listen = vi.spyOn(NetServer.prototype, 'listen')
    onTestFinished(() => listen.mockRestore())
    const { servers, gateway, log } = await setup()
    const endpointServer = listen.mock.contexts.at(-1) as NetServer
    expect(endpointServer.address()).toMatchObject({ address: '127.0.0.1', port: Number(new URL(servers[0]!.url).port) })

    const other = await startAgentEndpoint({ gateway, hostServer: { name: 'ultra', tools: [] }, log })
    onTestFinished(() => other.close())
    const [otherServer] = await other.servers()
    expect(bearerOf(otherServer!)).not.toBe(bearerOf(servers[0]!))
    expect(Buffer.from(bearerOf(otherServer!), 'base64url')).toHaveLength(32)
  })

  it('ends with close', async () => {
    const { endpoint, servers } = await setup(approve)
    const { url } = servers[0]!
    expect(await acceptsConnections(url)).toBe(true)

    await endpoint.close()

    expect(await acceptsConnections(url)).toBe(false)
  })

  it('ends with close while a call still waits for its approval', async () => {
    const authorizeCall = vi.fn(() => new Promise<boolean>(() => {}))
    const { endpoint, connect, events, notes } = await setup(authorizeCall)
    const client = await connect('notes')
    void client.callTool({ name: 'create_note', arguments: {} }).catch(() => undefined)
    await vi.waitFor(() => expect(authorizeCall).toHaveBeenCalledTimes(1))

    await endpoint.close()

    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'finished', outcome: 'failed' }))
    expect(notes.calls).toEqual([])
  })
})

describe('connector tools', () => {
  it('are listed and callable on each upstream when the call is approved', async () => {
    const { gateway, connect, call, notes, tasks, events } = await setup(approve)
    const listed = await gateway.listTools('notes')

    expect(await (await connect('notes')).listTools()).toMatchObject({ tools: listed.ok && listed.value })
    expect(textOf(await call('notes', 'create_note', { title: 'a' }))).toBe('{"title":"a"}')
    expect(textOf(await call('tasks', 'create_task', { title: 'b' }))).toBe('{"title":"b"}')

    expect(notes.calls).toEqual([{ tool: 'create_note', args: { title: 'a' } }])
    expect(tasks.calls).toEqual([{ tool: 'create_task', args: { title: 'b' } }])
    expect(summary(events)).toEqual([
      ['started', 'notes', 'create_note'],
      ['finished', 'notes', 'create_note', 'succeeded'],
      ['started', 'tasks', 'create_task'],
      ['finished', 'tasks', 'create_task', 'succeeded']
    ])
  })

  it('reach authorizeCall with the same call as the events, with the listing entry when it is known', async () => {
    const authorizeCall = vi.fn(async (_call: AgentToolCall) => true)
    const { connect, events, notes } = await setup(authorizeCall)
    const client = await connect('notes')
    await client.callTool({ name: 'create_note', arguments: { title: 'a' } })
    await client.listTools()
    await client.callTool({ name: 'create_note', arguments: { title: 'b' } })

    const [first, second] = authorizeCall.mock.calls.map(([toolCall]) => toolCall)
    expect(first).toMatchObject({ source: 'connector', server: 'notes', tool: 'create_note', args: { title: 'a' } })
    expect(first?.info).toBeUndefined()
    expect(second?.info).toMatchObject({ name: 'create_note', annotations: { readOnlyHint: false } })
    expect(first?.callId).not.toBe(second?.callId)
    expect(events.map((event) => event.call)).toEqual([first, first, second, second])
    expect(notes.calls).toHaveLength(2)
  })

  it.each([
    ['authorizeCall answers false', async () => false],
    ['authorizeCall throws', async () => Promise.reject(new Error('dialog closed'))],
    ['authorizeCall is absent', undefined]
  ])('are not called on the upstream when %s', async (_, authorizeCall) => {
    const { call, notes, events } = await setup(authorizeCall)

    const result = await call('notes', 'create_note', { title: 'a' })

    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('denied by the user')
    expect(notes.calls).toEqual([])
    expect(notes.received.filter(({ body }) => body.method === 'tools/call')).toEqual([])
    expect(summary(events)).toEqual([
      ['started', 'notes', 'create_note'],
      ['finished', 'notes', 'create_note', 'denied']
    ])
  })

  it('are not called on the upstream when the agent disconnects before the approval', async () => {
    let answer = (_approved: boolean) => {}
    const authorizeCall = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)))
    const { connect, notes, events } = await setup(authorizeCall)
    const client = await connect('notes')
    const calling = client.callTool({ name: 'create_note', arguments: {} }).catch(() => 'closed')
    await vi.waitFor(() => expect(authorizeCall).toHaveBeenCalledTimes(1))

    await client.close()
    expect(await calling).toBe('closed')
    await vi.waitFor(() => expect(events).toHaveLength(2))
    answer(true)
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(events[1]).toMatchObject({ type: 'finished', outcome: 'failed' })
    expect(notes.calls).toEqual([])
  })

  it('tell the agent when the connector needs a new sign-in', async () => {
    const { call, notes, events } = await setup(approve)
    notes.rejectRefresh = true
    notes.failNextMcpRequests(1)

    const result = await call('notes', 'create_note', {})

    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('Ask the user to reconnect it in the app')
    expect(events.at(-1)).toMatchObject({ type: 'finished', outcome: 'failed', message: textOf(result) })
  })

  it.each([
    ['is removed', false],
    ['is replaced by another server with the same id', true]
  ])('are not sent when the connector %s while the call waits for approval', async (_, replaced) => {
    const { startServer, call, gateway, notes, events } = await setup(async () => {
      await gateway.remove('notes')
      if (replaced) expect(await addConnector(gateway, other)).toBe('notes')
      return true
    })
    const other = await startServer('Notes')

    const result = await call('notes', 'create_note', { title: 'for the first server' })

    expect(result.isError).toBe(true)
    expect(textOf(result)).toBe('The connector changed while the call waited for approval.')
    expect([...notes.calls, ...other.calls]).toEqual([])
    expect(summary(events)).toEqual([
      ['started', 'notes', 'create_note'],
      ['finished', 'notes', 'create_note', 'failed']
    ])
  })
})

it('returns the upstream result unchanged', async () => {
  const { log } = createFixture()
  const value: ToolResult = {
    content: [{ type: 'text', text: 'done', annotations: { audience: ['user'] } }],
    structuredContent: { count: 1 },
    _meta: { 'example.com/trace': 'abc' }
  }
  const gateway: Partial<McpGateway> = {
    list: async () => [{ id: 'notes', name: 'Notes', url: 'https://notes.example/mcp', state: 'connected' }],
    callTool: async () => ({ ok: true, value })
  }
  const endpoint = await startAgentEndpoint({
    gateway: gateway as McpGateway,
    hostServer: { name: 'ultra', tools: [] },
    authorizeCall: approve,
    log
  })
  onTestFinished(() => endpoint.close())
  const client = await connectAgent((await endpoint.servers())[1]!)

  expect(await client.callTool({ name: 'count', arguments: {} })).toEqual(value)
})

describe('host tools', () => {
  it('are listed and callable without an approval', async () => {
    const authorizeCall = vi.fn(async () => false)
    const { connect, call, events } = await setup(authorizeCall)
    const { handler: _, ...listing } = greet

    expect(await (await connect('ultra')).listTools()).toMatchObject({ tools: [listing] })
    const result = await call('ultra', 'greet', { name: 'Ada' })

    expect(textOf(result)).toBe('Hello Ada')
    expect(authorizeCall).not.toHaveBeenCalled()
    expect(events).toEqual([
      { type: 'started', call: expect.objectContaining({ source: 'host', server: 'ultra', tool: 'greet', info: listing }) },
      { type: 'finished', call: events[0]?.call, outcome: 'succeeded', result }
    ])
  })

  it('return an error result when the handler throws or the tool does not exist', async () => {
    const { call, events } = await setup()

    const thrown = await call('ultra', 'greet', {})
    const unknown = await call('ultra', 'nope', {})

    expect(thrown).toEqual({ content: [{ type: 'text', text: 'name must be a string' }], isError: true })
    expect(unknown).toEqual({ content: [{ type: 'text', text: 'Unknown tool: nope' }], isError: true })
    expect(events.map((event) => event.type === 'finished' && event.outcome).filter(Boolean)).toEqual(['failed', 'failed'])
  })
})

it('no event, tool result or log line holds the endpoint token or an upstream token', async () => {
  const { call, issuedSecrets, leakedSecrets, bearerTokens, outputs, notes } = await setup(approve)
  await call('notes', 'create_note', {})
  await call('ultra', 'greet', { name: 'Ada' })
  notes.echoTokenInNextMcpRequest()
  await call('notes', 'create_note', {})
  notes.rejectRefresh = true
  notes.failNextMcpRequests(1)
  await call('notes', 'create_note', {})

  expect(issuedSecrets()).toContain(bearerTokens[0])
  expect(outputs.join('\n')).toContain('"outcome":"succeeded"')
  expect(leakedSecrets()).toEqual([])
})
