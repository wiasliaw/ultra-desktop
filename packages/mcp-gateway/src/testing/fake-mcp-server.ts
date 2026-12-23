import { toNodeHandler } from '@modelcontextprotocol/node'
import { createMcpHandler, ProtocolError, ProtocolErrorCode, Server, type Tool } from '@modelcontextprotocol/server'
import { startFakeOAuthServer, type FakeOAuthServer } from './fake-oauth-server.ts'

export interface FakeTool {
  readonly name: string
  readonly description?: string
  readonly inputSchema?: Readonly<Record<string, unknown>>
  readonly readOnly?: boolean
  readonly handler?: (args: Record<string, unknown>) => unknown
}

export interface FakeMcpServer extends FakeOAuthServer {
  readonly calls: readonly { readonly tool: string; readonly args: Record<string, unknown> }[]
  failNextMcpRequests(count: number): void
  echoTokenInNextMcpRequest(): void
}

export async function startFakeMcpServer(options: {
  readonly name: string
  readonly title?: string
  readonly tools: readonly FakeTool[]
  readonly requireAuth?: boolean
  readonly authorizationEndpoint?: string
  readonly port?: number
}): Promise<FakeMcpServer> {
  const { name, title, tools, requireAuth = true, authorizationEndpoint, port } = options
  const calls: { tool: string; args: Record<string, unknown> }[] = []
  let requestsToFail = 0
  let echoToken = false

  const handler = toNodeHandler(
    createMcpHandler(() => {
      const server = new Server({ name, title, version: '0.0.0' }, { capabilities: { tools: {} } })
      server.setRequestHandler('tools/list', () => ({ tools: tools.map(toListing) }))
      server.setRequestHandler('tools/call', async ({ params }) => {
        const tool = tools.find((candidate) => candidate.name === params.name)
        if (!tool) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown tool: ${params.name}`)
        const args = params.arguments ?? {}
        calls.push({ tool: tool.name, args })
        return callFakeTool(tool, args)
      })
      return server
    })
  )

  const oauthServer = await startFakeOAuthServer({
    authorizationEndpoint,
    port,
    async handleMcp({ request, response, body, hasValidToken }) {
      const authorized = hasValidToken || !requireAuth
      if (authorized && echoToken) {
        echoToken = false
        response.writeHead(500, { 'content-type': 'text/plain' }).end(`cannot serve ${request.headers.authorization}`)
        return
      }
      if (authorized && requestsToFail === 0) {
        await handler(request, response, request.method === 'POST' ? body : undefined)
        return
      }
      if (authorized) requestsToFail -= 1
      const metadataUrl = `${oauthServer.issuer}/.well-known/oauth-protected-resource/mcp`
      response
        .writeHead(401, { 'www-authenticate': `Bearer error="invalid_token", resource_metadata="${metadataUrl}"` })
        .end()
    }
  })

  return Object.assign(oauthServer, {
    calls,
    failNextMcpRequests(count: number) {
      requestsToFail = count
    },
    echoTokenInNextMcpRequest() {
      echoToken = true
    }
  })
}

async function callFakeTool({ handler = (args) => args }: FakeTool, args: Record<string, unknown>) {
  try {
    return { content: [{ type: 'text' as const, text: JSON.stringify((await handler(args)) ?? null) }] }
  } catch (error) {
    return { content: [{ type: 'text' as const, text: String(error) }], isError: true }
  }
}

function toListing({ name, description, inputSchema, readOnly }: FakeTool): Tool {
  return {
    name,
    description,
    inputSchema: { type: 'object', ...inputSchema },
    ...(readOnly !== undefined && { annotations: { readOnlyHint: readOnly } })
  }
}
