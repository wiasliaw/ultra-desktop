import { toNodeHandler, type NodeMcpRequestHandler } from '@modelcontextprotocol/node'
import { createMcpHandler, ProtocolError, ProtocolErrorCode, Server, type Tool } from '@modelcontextprotocol/server'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, messageOf } from './errors.ts'
import type { Connector, GatewayError, Logger, McpGateway, ToolAnnotations, ToolInfo, ToolResult } from './types.ts'

export interface HostTool {
  readonly name: string
  readonly title?: string
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
  readonly annotations?: ToolAnnotations
  handler(args: Readonly<Record<string, unknown>>): Promise<ToolResult>
}

export interface AgentToolCall {
  readonly callId: string
  readonly source: 'connector' | 'host'
  readonly server: string
  readonly tool: string
  readonly args: Readonly<Record<string, unknown>>
  readonly info?: ToolInfo
}

export type AgentToolEvent =
  | { readonly type: 'started'; readonly call: AgentToolCall }
  | {
      readonly type: 'finished'
      readonly call: AgentToolCall
      readonly outcome: 'succeeded' | 'failed' | 'denied'
      readonly result?: ToolResult
      readonly message?: string
    }

export interface AgentMcpServer {
  readonly name: string
  readonly url: string
  readonly headers: readonly { readonly name: string; readonly value: string }[]
}

export interface AgentEndpoint {
  servers(): Promise<readonly AgentMcpServer[]>
  close(): Promise<void>
}

interface ToolProvider {
  readonly source: AgentToolCall['source']
  readonly name: string
  readonly title?: string
  list(): Promise<readonly ToolInfo[]>
  find(tool: string): ToolInfo | undefined
  run(call: AgentToolCall, cancelled: AbortSignal): Promise<Completion>
}

type Completion =
  | { readonly outcome: 'succeeded' | 'failed'; readonly result: ToolResult }
  | { readonly outcome: 'failed' | 'denied'; readonly message: string }

const LOOPBACK_ADDRESS = '127.0.0.1'
const ROUTE_PREFIX = '/mcp/'

export async function startAgentEndpoint(options: {
  readonly gateway: McpGateway
  readonly hostServer: { readonly name: string; readonly tools: readonly HostTool[] }
  readonly authorizeCall?: (call: AgentToolCall) => Promise<boolean>
  readonly onToolEvent?: (event: AgentToolEvent) => void
  readonly log: Logger
}): Promise<AgentEndpoint> {
  const { gateway, hostServer, authorizeCall = async () => false, onToolEvent, log } = options
  if ((await gateway.list()).some(({ id }) => id === hostServer.name)) {
    throw new Error(`The connector id "${hostServer.name}" is reserved for the host server.`)
  }
  const bearerToken = randomBytes(32).toString('base64url')
  const listings = new Map<string, { readonly url: string; readonly tools: readonly ToolInfo[] }>()

  const httpServer = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      log.warn(`agent endpoint: request failed (${describe(error)})`)
      if (!response.headersSent) response.writeHead(500)
      response.end()
    })
  })
  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject)
    httpServer.listen(0, LOOPBACK_ADDRESS, resolve)
  })
  const host = `${LOOPBACK_ADDRESS}:${(httpServer.address() as AddressInfo).port}`

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.headers.host !== host) {
      response.writeHead(403).end()
      return
    }
    if (!hasBearerToken(request, bearerToken)) {
      response.writeHead(401, { 'www-authenticate': 'Bearer' }).end()
      return
    }
    const provider = await providerFor(new URL(request.url ?? '/', `http://${host}`).pathname)
    if (!provider) {
      response.writeHead(404).end()
      return
    }
    await mcpHandler(provider)(request, response)
  }

  async function providerFor(path: string): Promise<ToolProvider | undefined> {
    if (path === routeTo(hostServer.name)) return hostProvider(hostServer)
    const connector = (await gateway.list()).find(({ id }) => path === routeTo(id))
    return connector && connectorProvider(connector)
  }

  function hostProvider({ name, tools }: typeof hostServer): ToolProvider {
    const infos = tools.map(({ handler: _, ...info }): ToolInfo => info)
    return {
      source: 'host',
      name,
      list: async () => infos,
      find: (tool) => infos.find((info) => info.name === tool),
      async run({ tool, args }) {
        const found = tools.find((candidate) => candidate.name === tool)
        return found ? completed(await found.handler(args)) : failed(`Unknown tool: ${tool}`)
      }
    }
  }

  function connectorProvider({ id, name, url }: Connector): ToolProvider {
    return {
      source: 'connector',
      name: id,
      title: name,
      async list() {
        const tools = await gateway.listTools(id)
        if (!tools.ok) throw new ProtocolError(ProtocolErrorCode.InternalError, explain(tools.error))
        listings.set(id, { url, tools: tools.value })
        return tools.value
      },
      find(tool) {
        const listing = listings.get(id)
        return listing?.url === url ? listing.tools.find((info) => info.name === tool) : undefined
      },
      async run(call, cancelled) {
        const decision = await Promise.race([authorize(call), aborted(cancelled)])
        if (decision === 'aborted') return failed('The agent cancelled the tool call.')
        if (!decision) return { outcome: 'denied', message: 'The tool call was denied by the user.' }
        const current = (await gateway.list()).find((connector) => connector.id === id)
        if (current?.url !== url) return failed('The connector changed while the call waited for approval.')
        const result = await gateway.callTool(id, call.tool, call.args)
        return result.ok ? completed(result.value) : failed(explain(result.error))
      }
    }
  }

  async function authorize(call: AgentToolCall): Promise<boolean> {
    try {
      return (await authorizeCall(call)) === true
    } catch (error) {
      log.warn(`agent endpoint: the approval of ${call.server}/${call.tool} failed (${describe(error)}); denying the call`)
      return false
    }
  }

  function emit(event: AgentToolEvent): void {
    try {
      onToolEvent?.(event)
    } catch (error) {
      log.warn(`agent endpoint: a tool event listener failed (${describe(error)})`)
    }
  }

  function mcpHandler(provider: ToolProvider): NodeMcpRequestHandler {
    const createToolServer = () => {
      const { source, name, title } = provider
      const server = new Server({ name, title, version: '0.0.0' }, { capabilities: { tools: {} } })
      server.setRequestHandler('tools/list', async () => ({ tools: (await provider.list()) as Tool[] }))
      server.setRequestHandler('tools/call', async ({ params }, context) => {
        const call: AgentToolCall = {
          callId: randomUUID(),
          source,
          server: name,
          tool: params.name,
          args: params.arguments ?? {},
          info: provider.find(params.name)
        }
        emit({ type: 'started', call })
        const completion = await provider.run(call, context.mcpReq.signal).catch((error) => failed(messageOf(error)))
        emit({ type: 'finished', call, ...completion })
        return 'result' in completion ? completion.result : errorResult(completion.message)
      })
      return server
    }
    // An approval can take minutes. An SSE response sends its headers at once and then keep-alive
    // comments, so the agent does not run into an HTTP timeout.
    return toNodeHandler(createMcpHandler(createToolServer, { responseMode: 'sse' }))
  }

  return {
    async servers() {
      const headers = [{ name: 'Authorization', value: `Bearer ${bearerToken}` }]
      const connected = (await gateway.list()).filter(({ state }) => state === 'connected')
      return [hostServer.name, ...connected.map(({ id }) => id)].map((name) => ({
        name,
        url: `http://${host}${routeTo(name)}`,
        headers
      }))
    },
    close: () =>
      new Promise((resolve) => {
        httpServer.close(() => resolve())
        httpServer.closeAllConnections()
      })
  }
}

function routeTo(name: string): string {
  return `${ROUTE_PREFIX}${encodeURIComponent(name)}`
}

function hasBearerToken(request: IncomingMessage, token: string): boolean {
  const given = Buffer.from(request.headers.authorization ?? '')
  const expected = Buffer.from(`Bearer ${token}`)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

function aborted(signal: AbortSignal): Promise<'aborted'> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve('aborted')
    signal.addEventListener('abort', () => resolve('aborted'), { once: true })
  })
}

function completed(result: ToolResult): Completion {
  return { outcome: result.isError ? 'failed' : 'succeeded', result }
}

function failed(message: string): Completion {
  return { outcome: 'failed', message }
}

function errorResult(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true }
}

function explain({ kind, message }: GatewayError): string {
  switch (kind) {
    case 'needs_reauth':
      return `${message} The connector is signed out. Ask the user to reconnect it in the app, then try again.`
    case 'unknown_connector':
      return `Unknown connector. ${message}`
    case 'upstream_failed':
      return `The upstream server failed. ${message}`
  }
}
