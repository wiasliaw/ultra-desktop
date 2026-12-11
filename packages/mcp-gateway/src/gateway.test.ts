import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createMcpGateway } from './gateway.ts'
import type { SecretStore } from './secret-store.ts'
import {
  followAuthorizationRedirect,
  sha256Base64Url,
  startFakeOAuthServer,
  TOKEN_LIFETIME_SECONDS,
  type FakeOAuthServer,
  type ReceivedRequest
} from './testing/fake-oauth-server.ts'

const TOKEN_LIFETIME_MS = TOKEN_LIFETIME_SECONDS * 1000

function memorySecretStore() {
  const entries = new Map<string, string>()
  const store: SecretStore = {
    get: async (key) => entries.get(key),
    set: async (key, value) => {
      entries.set(key, value)
    },
    delete: async (key) => {
      entries.delete(key)
    }
  }
  return { store, entries }
}

async function setup(options: { openBrowser?: (url: string) => Promise<void>; authorizationEndpoint?: string } = {}) {
  const server = await startFakeOAuthServer({ authorizationEndpoint: options.authorizationEndpoint })
  onTestFinished(() => server.close())
  const { store, entries } = memorySecretStore()
  const logs: string[] = []
  const clock = { now: Date.now() }
  const openBrowser = vi.fn(options.openBrowser ?? followAuthorizationRedirect)
  const createGateway = () =>
    createMcpGateway({
      connectors: { linear: { id: 'linear', url: server.mcpUrl, scopes: ['read'] } },
      secretStore: store,
      openBrowser,
      log: { info: (message) => logs.push(message), warn: (message) => logs.push(message) },
      now: () => clock.now
    })
  return { server, store, entries, logs, clock, openBrowser, createGateway, gateway: createGateway() }
}

function request(server: FakeOAuthServer, method: string, path: string): ReceivedRequest {
  const found = server.received.filter((entry) => entry.method === method && entry.path === path)
  expect(found).toHaveLength(1)
  return found[0]!
}

function tokenRequests(server: FakeOAuthServer): ReceivedRequest[] {
  return server.received.filter((entry) => entry.path === '/token')
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('connect', () => {
  it('discovers metadata, registers a client, opens the browser with PKCE S256 and takes the code on the loopback callback', async () => {
    const { server, gateway, openBrowser } = await setup()
    expect(await gateway.status('linear')).toBe('disconnected')

    await expect(gateway.connect('linear')).resolves.toEqual({ ok: true })

    expect(server.received.map((entry) => `${entry.method} ${entry.path}`)).toEqual([
      'GET /.well-known/oauth-protected-resource/mcp',
      'GET /.well-known/oauth-authorization-server',
      'POST /register',
      'GET /authorize',
      'POST /token'
    ])
    const registration = request(server, 'POST', '/register')
    const authorization = request(server, 'GET', '/authorize')
    const token = request(server, 'POST', '/token')

    expect(openBrowser).toHaveBeenCalledTimes(1)
    expect(openBrowser.mock.calls[0]?.[0]).toMatch(new RegExp(`^${server.issuer}/authorize\\?`))
    expect(authorization.query.redirect_uri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    expect(registration.body.redirect_uris).toEqual([authorization.query.redirect_uri])
    expect(authorization.query.code_challenge_method).toBe('S256')
    expect(token.body.grant_type).toBe('authorization_code')
    expect(token.body.redirect_uri).toBe(authorization.query.redirect_uri)
    expect(sha256Base64Url(String(token.body.code_verifier))).toBe(authorization.query.code_challenge)

    expect(await gateway.status('linear')).toBe('connected')
    expect(await gateway.accessToken('linear')).toBe(server.tokenResponses[0]?.access_token)
  })

  it('requests only the read scope while the server offers more', async () => {
    const { server, gateway } = await setup()

    await gateway.connect('linear')

    const metadata = (await (await fetch(`${server.issuer}/.well-known/oauth-authorization-server`)).json()) as {
      scopes_supported: string[]
    }
    expect(metadata.scopes_supported).toEqual(['read', 'write', 'offline_access'])
    expect(request(server, 'GET', '/authorize').query.scope).toBe('read')
    expect(request(server, 'POST', '/register').body.scope).toBe('read')
    expect(server.tokenResponses[0]?.scope).toBe('read')
  })

  it('returns denied and stores nothing when the user rejects the authorization', async () => {
    const { server, gateway, entries } = await setup()
    server.denyAuthorization = true

    await expect(gateway.connect('linear')).resolves.toEqual({ ok: false, error: 'denied' })

    expect(entries.size).toBe(0)
    expect(await gateway.status('linear')).toBe('disconnected')
  })

  it('does not hand a non-https authorization URL to the browser', async () => {
    const { gateway, openBrowser } = await setup({ authorizationEndpoint: 'file:///etc/hosts' })

    await expect(gateway.connect('linear')).resolves.toEqual({ ok: false, error: 'failed' })

    expect(openBrowser).not.toHaveBeenCalled()
  })
})

describe('SecretStore', () => {
  it('holds the client registration and the tokens, and a new gateway resumes from it alone', async () => {
    const { server, gateway, entries, createGateway } = await setup()

    await gateway.connect('linear')

    const [issued] = server.tokenResponses
    const clientId = request(server, 'GET', '/authorize').query.client_id
    expect([...entries.keys()]).toEqual(['mcp-connector:linear'])
    const stored = [...entries.values()].join('')
    expect(stored).toContain(clientId)
    expect(stored).toContain(issued?.access_token)
    expect(stored).toContain(issued?.refresh_token)

    const restarted = createGateway()
    expect(await restarted.status('linear')).toBe('connected')
    expect(await restarted.accessToken('linear')).toBe(issued?.access_token)
  })
})

describe('accessToken', () => {
  it('returns the stored token while it is valid and refreshes it first once it expires', async () => {
    const { server, gateway, entries, clock } = await setup()
    await gateway.connect('linear')
    const [first] = server.tokenResponses

    expect(await gateway.accessToken('linear')).toBe(first?.access_token)
    expect(tokenRequests(server)).toHaveLength(1)

    clock.now += TOKEN_LIFETIME_MS
    const token = await gateway.accessToken('linear')

    const second = server.tokenResponses[1]
    expect(token).toBe(second?.access_token)
    expect(token).not.toBe(first?.access_token)
    expect(tokenRequests(server).at(-1)?.body).toMatchObject({
      grant_type: 'refresh_token',
      refresh_token: first?.refresh_token
    })
    const stored = [...entries.values()].join('')
    expect(stored).toContain(second?.access_token)
    expect(stored).not.toContain(first?.access_token)
    expect(await gateway.status('linear')).toBe('connected')
  })

  it('sends one refresh request for concurrent callers', async () => {
    const { server, gateway, clock } = await setup()
    await gateway.connect('linear')
    clock.now += TOKEN_LIFETIME_MS

    const tokens = await Promise.all([gateway.accessToken('linear'), gateway.accessToken('linear')])

    expect(tokens).toEqual([server.tokenResponses[1]?.access_token, server.tokenResponses[1]?.access_token])
    expect(tokenRequests(server)).toHaveLength(2)
  })

  it.each([
    ['the server rejects the refresh token', (server: FakeOAuthServer) => void (server.rejectRefresh = true)],
    ['the server is unreachable', (server: FakeOAuthServer) => server.close()]
  ])('moves the connector to needs_reauth without throwing when %s', async (_, breakServer) => {
    const { server, gateway, clock } = await setup()
    await gateway.connect('linear')
    await breakServer(server)
    clock.now += TOKEN_LIFETIME_MS

    await expect(gateway.accessToken('linear')).resolves.toBeUndefined()

    expect(await gateway.status('linear')).toBe('needs_reauth')
  })
})

describe('disconnect', () => {
  it('deletes the stored tokens and client registration', async () => {
    const { gateway, entries } = await setup()
    await gateway.connect('linear')
    expect(entries.size).toBe(1)

    await gateway.disconnect('linear')

    expect(entries.size).toBe(0)
    expect(await gateway.status('linear')).toBe('disconnected')
    expect(await gateway.accessToken('linear')).toBeUndefined()
  })

  it('cancels an authorization that is still waiting for the browser', async () => {
    const { gateway, entries, openBrowser } = await setup({ openBrowser: async () => {} })
    const connecting = gateway.connect('linear')
    await vi.waitFor(() => expect(openBrowser).toHaveBeenCalledTimes(1))
    expect(await gateway.status('linear')).toBe('authorizing')

    await gateway.disconnect('linear')

    await expect(connecting).resolves.toEqual({ ok: false, error: 'cancelled' })
    expect(entries.size).toBe(0)
    expect(await gateway.status('linear')).toBe('disconnected')
  })
})

describe('logs', () => {
  it('contain no token, code or PKCE verifier across connect, refresh, failed refresh, reconnect and disconnect', async () => {
    const { server, gateway, logs, clock } = await setup()
    const consoleLines: string[] = []
    for (const method of ['debug', 'error', 'info', 'log', 'warn'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        consoleLines.push(args.map(String).join(' '))
      })
    }

    await gateway.connect('linear')
    await gateway.accessToken('linear')
    clock.now += TOKEN_LIFETIME_MS
    await gateway.accessToken('linear')
    server.rejectRefresh = true
    clock.now += TOKEN_LIFETIME_MS
    await gateway.accessToken('linear')
    expect(await gateway.status('linear')).toBe('needs_reauth')
    server.rejectRefresh = false
    await gateway.connect('linear')
    await gateway.accessToken('linear')
    await gateway.disconnect('linear')

    const secrets = [
      ...server.tokenResponses.flatMap((tokens) => [tokens.access_token, tokens.refresh_token]),
      ...tokenRequests(server).flatMap((entry) => [entry.body.code, entry.body.code_verifier, entry.body.refresh_token])
    ].filter((secret): secret is string => typeof secret === 'string')
    expect(server.tokenResponses).toHaveLength(3)
    expect(logs.length).toBeGreaterThan(0)
    const output = [...logs, ...consoleLines].join('\n')
    expect(secrets.filter((secret) => output.includes(secret))).toEqual([])
  })
})
