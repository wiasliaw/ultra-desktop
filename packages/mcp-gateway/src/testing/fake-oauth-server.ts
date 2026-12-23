import { createHash, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface ReceivedRequest {
  readonly method: string
  readonly path: string
  readonly query: Readonly<Record<string, string>>
  readonly body: Readonly<Record<string, unknown>>
}

export interface TokenResponse {
  readonly access_token: string
  readonly refresh_token: string
  readonly token_type: 'Bearer'
  readonly expires_in: number
  readonly scope: string
}

export interface FakeOAuthServer {
  readonly issuer: string
  readonly mcpUrl: string
  readonly received: readonly ReceivedRequest[]
  readonly tokenResponses: readonly TokenResponse[]
  readonly clientSecrets: readonly string[]
  denyAuthorization: boolean
  rejectRefresh: boolean
  tokenErrorFormat: 'json' | 'text'
  close(): Promise<void>
}

export const TOKEN_LIFETIME_SECONDS = 3600

export interface McpRequest {
  readonly request: IncomingMessage
  readonly response: ServerResponse
  readonly body: Readonly<Record<string, unknown>>
  readonly hasValidToken: boolean
}

interface PendingCode {
  readonly clientId: string
  readonly redirectUri: string
  readonly codeChallenge: string
  readonly scope: string
}

export async function startFakeOAuthServer(
  options: {
    readonly authorizationEndpoint?: string
    readonly port?: number
    readonly handleMcp?: (request: McpRequest) => Promise<void>
  } = {}
): Promise<FakeOAuthServer> {
  const clients = new Map<string, readonly string[]>()
  const codes = new Map<string, PendingCode>()
  const accessTokens = new Map<string, { readonly expiresAt: number }>()
  const refreshTokens = new Map<string, { readonly clientId: string; readonly scope: string }>()
  const received: ReceivedRequest[] = []
  const tokenResponses: TokenResponse[] = []
  const clientSecrets: string[] = []

  const httpServer = createServer((request, response) => {
    void handle(request, response).catch((error: unknown) => {
      response.writeHead(500).end(String(error))
    })
  })
  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject)
    httpServer.listen(options.port ?? 0, '127.0.0.1', resolve)
  })
  const issuer = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`
  const mcpUrl = `${issuer}/mcp`

  const state: FakeOAuthServer = {
    issuer,
    mcpUrl,
    received,
    tokenResponses,
    clientSecrets,
    denyAuthorization: false,
    rejectRefresh: false,
    tokenErrorFormat: 'json',
    close: () =>
      new Promise<void>((resolve) => {
        httpServer.close(() => resolve())
        httpServer.closeAllConnections()
      })
  }

  function issueTokens(clientId: string, scope: string): TokenResponse {
    const tokens: TokenResponse = {
      access_token: `fake-access-${randomBytes(18).toString('base64url')}`,
      refresh_token: `fake-refresh-${randomBytes(18).toString('base64url')}`,
      token_type: 'Bearer',
      expires_in: TOKEN_LIFETIME_SECONDS,
      scope
    }
    accessTokens.set(tokens.access_token, { expiresAt: Date.now() + TOKEN_LIFETIME_SECONDS * 1000 })
    refreshTokens.set(tokens.refresh_token, { clientId, scope })
    tokenResponses.push(tokens)
    return tokens
  }

  function hasValidToken(request: IncomingMessage): boolean {
    const [, token = ''] = /^Bearer (.+)$/.exec(request.headers.authorization ?? '') ?? []
    return Date.now() < (accessTokens.get(token)?.expiresAt ?? 0)
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', issuer)
    const body = await readBody(request)
    const query = Object.fromEntries(url.searchParams)
    received.push({ method: request.method ?? 'GET', path: url.pathname, query, body })
    const route = `${request.method} ${url.pathname}`

    if (url.pathname === '/mcp' && options.handleMcp) {
      await options.handleMcp({ request, response, body, hasValidToken: hasValidToken(request) })
    } else if (route === 'GET /.well-known/oauth-protected-resource/mcp') {
      json(response, 200, { resource: mcpUrl, authorization_servers: [issuer], scopes_supported: ['read', 'write'] })
    } else if (route === 'GET /.well-known/oauth-authorization-server') {
      json(response, 200, {
        issuer,
        authorization_endpoint: options.authorizationEndpoint ?? `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        registration_endpoint: `${issuer}/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        scopes_supported: ['read', 'write', 'offline_access']
      })
    } else if (route === 'POST /register') {
      const redirectUris = body.redirect_uris
      if (!Array.isArray(redirectUris) || redirectUris.length === 0) {
        json(response, 400, { error: 'invalid_redirect_uri' })
        return
      }
      const clientId = `fake-client-${clients.size + 1}`
      clients.set(clientId, redirectUris.map(String))
      const clientSecret = `fake-client-secret-${randomBytes(18).toString('base64url')}`
      clientSecrets.push(clientSecret)
      json(response, 201, {
        ...body,
        client_id: clientId,
        client_secret: clientSecret,
        client_id_issued_at: Math.floor(Date.now() / 1000)
      })
    } else if (route === 'GET /authorize') {
      const redirectUris = clients.get(query.client_id ?? '')
      const redirectUri = query.redirect_uri ?? ''
      if (
        !redirectUris?.includes(redirectUri) ||
        query.response_type !== 'code' ||
        query.code_challenge_method !== 'S256' ||
        !query.code_challenge
      ) {
        json(response, 400, { error: 'invalid_request' })
        return
      }
      const callback = new URL(redirectUri)
      if (query.state) callback.searchParams.set('state', query.state)
      if (state.denyAuthorization) {
        callback.searchParams.set('error', 'access_denied')
      } else {
        const code = `fake-code-${randomBytes(18).toString('base64url')}`
        codes.set(code, {
          clientId: query.client_id ?? '',
          redirectUri,
          codeChallenge: query.code_challenge,
          scope: query.scope ?? ''
        })
        callback.searchParams.set('code', code)
        callback.searchParams.set('iss', issuer)
      }
      response.writeHead(302, { location: callback.href }).end()
    } else if (route === 'POST /token') {
      if (body.grant_type === 'authorization_code') {
        const pending = codes.get(String(body.code))
        codes.delete(String(body.code))
        if (
          !pending ||
          pending.clientId !== body.client_id ||
          pending.redirectUri !== body.redirect_uri ||
          sha256Base64Url(String(body.code_verifier)) !== pending.codeChallenge
        ) {
          json(response, 400, { error: 'invalid_grant' })
          return
        }
        json(response, 200, issueTokens(pending.clientId, pending.scope))
      } else if (body.grant_type === 'refresh_token') {
        const grant = refreshTokens.get(String(body.refresh_token))
        if (state.rejectRefresh || !grant || grant.clientId !== body.client_id) {
          const message = `refresh token ${String(body.refresh_token)} was revoked`
          if (state.tokenErrorFormat === 'json') json(response, 400, { error: 'invalid_grant', error_description: message })
          else response.writeHead(400, { 'content-type': 'text/plain' }).end(message)
          return
        }
        refreshTokens.delete(String(body.refresh_token))
        json(response, 200, issueTokens(grant.clientId, grant.scope))
      } else {
        json(response, 400, { error: 'unsupported_grant_type' })
      }
    } else {
      json(response, 404, { error: 'not_found' })
    }
  }

  return state
}

export function sha256Base64Url(value: string): string {
  return createHash('sha256').update(value).digest('base64url')
}

export async function followAuthorizationRedirect(authorizationUrl: string): Promise<void> {
  const authorization = await fetch(authorizationUrl, { redirect: 'manual' })
  const location = authorization.headers.get('location')
  if (!location) throw new Error(`authorization endpoint answered ${authorization.status} without a redirect`)
  await (await fetch(location)).text()
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text) return {}
  if (request.headers['content-type']?.startsWith('application/json')) return JSON.parse(text) as Record<string, unknown>
  return Object.fromEntries(new URLSearchParams(text))
}

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
}
