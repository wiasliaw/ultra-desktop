import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { sha256Base64Url, TOKEN_LIFETIME_SECONDS, type FakeMcpServer, type FakeOAuthServer } from './testing/index.ts'
import { addConnector, createFixture } from './testing/gateway-fixture.ts'
import { acceptsConnections, listen } from './testing/listen.ts'

const TOKEN_LIFETIME_MS = TOKEN_LIFETIME_SECONDS * 1000

function tokenRequests(server: FakeOAuthServer) {
  return server.received.filter(({ path }) => path === '/token')
}

function oauthRequests(server: FakeOAuthServer) {
  return server.received.filter(({ path }) => path !== '/mcp').map(({ method, path }) => `${method} ${path}`)
}

function textResult(value: unknown) {
  return { ok: true, value: { content: [{ type: 'text', text: JSON.stringify(value) }] } }
}

describe('add', () => {
  it('connects two servers by URL and lists and calls the tools of each', async () => {
    const { gateway, startServer } = createFixture()
    const notes = await startServer('Notes', { title: 'Team Notes' })
    const tasks = await startServer('Task Tracker', {
      tools: [{ name: 'create_task', description: 'Create a task', inputSchema: { properties: { title: { type: 'string' } } } }]
    })

    const first = await gateway.add(notes.mcpUrl)
    const second = await gateway.add(tasks.mcpUrl)

    expect(first).toEqual({ ok: true, connector: { id: 'notes', name: 'Team Notes', url: notes.mcpUrl } })
    expect(second).toEqual({ ok: true, connector: { id: 'task-tracker', name: 'Task Tracker', url: tasks.mcpUrl } })
    expect((await gateway.list()).map(({ id, state }) => [id, state])).toEqual([
      ['notes', 'connected'],
      ['task-tracker', 'connected']
    ])

    expect(await gateway.listTools('notes')).toEqual({
      ok: true,
      value: [
        {
          name: 'list_notes',
          description: 'List notes',
          inputSchema: { type: 'object' },
          annotations: { readOnlyHint: true }
        },
        {
          name: 'create_note',
          description: 'Create a note',
          inputSchema: { type: 'object' },
          annotations: { readOnlyHint: false }
        }
      ]
    })
    expect(await gateway.listTools('task-tracker')).toEqual({
      ok: true,
      value: [
        {
          name: 'create_task',
          description: 'Create a task',
          inputSchema: { type: 'object', properties: { title: { type: 'string' } } }
        }
      ]
    })

    expect(await gateway.callTool('notes', 'list_notes', {})).toEqual(textResult(['first note']))
    expect(await gateway.callTool('task-tracker', 'create_task', { title: 'Ship it' })).toEqual(
      textResult({ title: 'Ship it' })
    )
    expect(notes.calls).toEqual([{ tool: 'list_notes', args: {} }])
    expect(tasks.calls).toEqual([{ tool: 'create_task', args: { title: 'Ship it' } }])
  })

  it('runs discovery, client registration and PKCE with the scopes that the server publishes', async () => {
    const { gateway, startServer, openBrowser } = createFixture()
    const server = await startServer('Notes')

    await addConnector(gateway, server)

    expect(oauthRequests(server)).toEqual([
      'GET /.well-known/oauth-protected-resource/mcp',
      'GET /.well-known/oauth-authorization-server',
      'POST /register',
      'GET /authorize',
      'POST /token'
    ])
    expect(openBrowser).toHaveBeenCalledTimes(1)
    const authorization = server.received.find(({ path }) => path === '/authorize')!
    const [token] = tokenRequests(server)
    expect(authorization.query.redirect_uri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    expect(authorization.query.scope).toBe('read write offline_access')
    expect(authorization.query.code_challenge_method).toBe('S256')
    expect(sha256Base64Url(String(token?.body.code_verifier))).toBe(authorization.query.code_challenge)
  })

  it('adds a server that needs no authorization without opening the browser', async () => {
    const { gateway, startServer, openBrowser, secrets } = createFixture()
    const server = await startServer('Open Notes', { requireAuth: false })

    const id = await addConnector(gateway, server)

    expect(openBrowser).not.toHaveBeenCalled()
    expect(secrets.size).toBe(0)
    expect(await gateway.callTool(id, 'create_note', { title: 'a' })).toEqual(textResult({ title: 'a' }))
  })

  it('gives servers with the same name different ids and avoids reserved ids', async () => {
    const { gateway, startServer } = createFixture({ reservedIds: ['ultra'] })
    const ids: string[] = []
    for (const name of ['Ultra', 'Notes', 'Notes', '***', 'A very long server name that goes on and on', '-Notes-']) {
      ids.push(await addConnector(gateway, await startServer(name, { requireAuth: false })))
    }
    expect(ids).toEqual(['ultra-2', 'notes', 'notes-2', 'server', 'a-very-long-server-name-that-goe', 'notes-3'])
  })

  it.each(['not a url', 'ftp://example.com/mcp', 'http://example.com/mcp', 'https://user:password@example.com/mcp'])(
    'rejects %s as invalid_url',
    async (url) => {
      const { gateway, secrets, disk } = createFixture()

      expect(await gateway.add(url)).toMatchObject({ ok: false, error: 'invalid_url' })

      expect(await gateway.list()).toEqual([])
      expect(secrets.size).toBe(0)
      expect(disk.connectors).toBe('[]')
    }
  )

  it('rejects a URL that is already in the list', async () => {
    const { gateway, startServer, secrets, disk } = createFixture()
    const server = await startServer('Notes')
    await addConnector(gateway, server)
    const before = { list: await gateway.list(), secrets: new Map(secrets), disk: disk.connectors }

    for (const url of [server.mcpUrl, `${server.mcpUrl}/`, `${server.mcpUrl}#top`, server.mcpUrl.replace('http', 'HTTP')]) {
      expect(await gateway.add(url)).toMatchObject({ ok: false, error: 'duplicate' })
    }

    expect({ list: await gateway.list(), secrets, disk: disk.connectors }).toEqual(before)
  })

  it('keeps one connector when the same URL is added twice at the same time', async () => {
    const { gateway, startServer, secrets } = createFixture()
    const server = await startServer('Notes')

    const results = await Promise.all([gateway.add(server.mcpUrl), gateway.add(server.mcpUrl)])

    expect(results.map((result) => (result.ok ? 'ok' : result.error)).sort()).toEqual(['duplicate', 'ok'])
    expect(await gateway.list()).toHaveLength(1)
    expect(secrets.size).toBe(1)
  })

  describe('leaves the list and the secret store unchanged', () => {
    async function setup() {
      const fixture = createFixture()
      const existing = await fixture.startServer('Existing')
      await addConnector(fixture.gateway, existing)
      const changes = vi.fn()
      fixture.gateway.onChange(changes)
      const before = { list: await fixture.gateway.list(), secrets: new Map(fixture.secrets), disk: fixture.disk.connectors }
      const expectUnchanged = async () => {
        expect({
          list: await fixture.gateway.list(),
          secrets: fixture.secrets,
          disk: fixture.disk.connectors
        }).toEqual(before)
        expect(changes).not.toHaveBeenCalled()
      }
      return { ...fixture, expectUnchanged }
    }

    it('when no server listens at the URL', async () => {
      const { gateway, startServer, expectUnchanged } = await setup()
      const closed = await startServer('Closed')
      await closed.close()

      expect(await gateway.add(closed.mcpUrl)).toMatchObject({ ok: false, error: 'unreachable' })
      await expectUnchanged()
    })

    it.each([
      ['a web page', 200, 'text/html', '<p>hello</p>'],
      ['other JSON', 200, 'application/json', '{"hello":"world"}'],
      ['not found', 404, 'text/plain', 'nothing here']
    ])('when the URL answers with %s', async (_, status, contentType, body) => {
      const { gateway, expectUnchanged } = await setup()
      const url = await startWebServer(status, contentType, body)

      expect(await gateway.add(url)).toMatchObject({ ok: false, error: 'unreachable' })
      await expectUnchanged()
    })

    it('when the user denies the authorization', async () => {
      const { gateway, startServer, expectUnchanged } = await setup()
      const server = await startServer('Notes')
      server.denyAuthorization = true

      expect(await gateway.add(server.mcpUrl)).toMatchObject({ ok: false, error: 'denied' })
      await expectUnchanged()
    })

    it('when the signal cancels while the server does not answer', async () => {
      const { gateway, expectUnchanged } = await setup()
      const onRequest = vi.fn()
      const url = await startSilentServer(onRequest)
      const cancel = new AbortController()

      const adding = gateway.add(url, { signal: cancel.signal })
      await vi.waitFor(() => expect(onRequest).toHaveBeenCalled())
      cancel.abort()

      expect(await adding).toMatchObject({ ok: false, error: 'cancelled' })
      await expectUnchanged()
    })

    it('when the signal cancels while the authorization server does not answer', async () => {
      const { gateway, expectUnchanged } = await setup()
      const onDiscovery = vi.fn()
      const url = await listen((request, response) => {
        if (request.url === '/mcp') response.writeHead(401).end()
        else onDiscovery()
      })
      const cancel = new AbortController()

      const adding = gateway.add(url, { signal: cancel.signal })
      await vi.waitFor(() => expect(onDiscovery).toHaveBeenCalled())
      cancel.abort()

      expect(await adding).toMatchObject({ ok: false, error: 'cancelled' })
      await expectUnchanged()
    })

    it('when the signal cancels a sign-in that waits for the browser', async () => {
      const { gateway, startServer, openBrowser, expectUnchanged } = await setup()
      const server = await startServer('Notes')
      openBrowser.mockClear().mockImplementation(async () => {})
      const cancel = new AbortController()

      const adding = gateway.add(server.mcpUrl, { signal: cancel.signal })
      await vi.waitFor(() => expect(openBrowser).toHaveBeenCalledTimes(1))
      cancel.abort()

      expect(await adding).toMatchObject({ ok: false, error: 'cancelled' })
      await expectUnchanged()
    })

    it('when the signal cancels after the sign-in, before the connector is saved', async () => {
      const { gateway, startServer, connectorStore, expectUnchanged } = await setup()
      const server = await startServer('Notes')
      let failSave = (_reason: Error) => {}
      const save = vi
        .spyOn(connectorStore, 'save')
        .mockReturnValueOnce(new Promise((_, reject) => (failSave = reject)))
      const blocking = gateway.add((await startServer('Blocking', { requireAuth: false })).mcpUrl)
      await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1))
      const cancel = new AbortController()

      const adding = gateway.add(server.mcpUrl, { signal: cancel.signal })
      await vi.waitFor(() =>
        expect(server.received.filter(({ body }) => body.method === 'notifications/initialized')).toHaveLength(1)
      )
      await new Promise((resolve) => setTimeout(resolve, 50))
      cancel.abort()
      failSave(new Error('disk full'))

      expect(await blocking).toMatchObject({ ok: false, error: 'failed' })
      expect(await adding).toMatchObject({ ok: false, error: 'cancelled' })
      await expectUnchanged()
    })

    it('when the sign-in takes too long', async () => {
      const { gateway, startServer, openBrowser, expectUnchanged } = await setup()
      const server = await startServer('Notes')
      const timeout = new AbortController()
      vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal)
      onTestFinished(() => vi.mocked(AbortSignal.timeout).mockRestore())
      openBrowser.mockClear().mockImplementation(async () => {})

      const adding = gateway.add(server.mcpUrl)
      await vi.waitFor(() => expect(openBrowser).toHaveBeenCalledTimes(1))
      timeout.abort(new DOMException('timed out', 'TimeoutError'))

      expect(await adding).toMatchObject({ ok: false, error: 'timed_out' })
      await expectUnchanged()
    })

    it('when the connector list cannot be saved', async () => {
      const { gateway, startServer, connectorStore, expectUnchanged } = await setup()
      const server = await startServer('Notes')
      vi.spyOn(connectorStore, 'save').mockRejectedValue(new Error('disk full'))

      expect(await gateway.add(server.mcpUrl)).toMatchObject({
        ok: false,
        error: 'failed',
        message: expect.stringContaining('disk full')
      })
      await expectUnchanged()
    })
  })

  it('sends no token request for a callback with a wrong or missing state', async () => {
    const { gateway, startServer, openBrowser } = createFixture()
    const server = await startServer('Notes')
    openBrowser.mockImplementation(async () => {})
    const cancel = new AbortController()
    const adding = gateway.add(server.mcpUrl, { signal: cancel.signal })
    await vi.waitFor(() => expect(openBrowser).toHaveBeenCalledTimes(1))
    const redirectUrl = redirectUrlOf(openBrowser.mock.calls[0]![0])

    for (const query of ['?code=other', '?code=other&state=wrong']) {
      expect((await fetch(`${redirectUrl}${query}`)).status).toBe(400)
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
    cancel.abort()

    expect(await adding).toMatchObject({ ok: false, error: 'cancelled' })
    expect(tokenRequests(server)).toEqual([])
  })

  it.each([
    ['a finished sign-in', false],
    ['a cancelled sign-in', true]
  ])('closes the loopback receiver after %s', async (_, cancelled) => {
    const { gateway, startServer, openBrowser } = createFixture()
    const server = await startServer('Notes')
    const cancel = new AbortController()
    if (cancelled) openBrowser.mockImplementation(async () => cancel.abort())

    expect(await gateway.add(server.mcpUrl, { signal: cancel.signal })).toMatchObject({ ok: !cancelled })

    expect(await acceptsConnections(redirectUrlOf(openBrowser.mock.calls[0]![0]))).toBe(false)
  })

  it('reads the resource metadata from the URL that the server names in its 401 answer', async () => {
    const { gateway } = createFixture()
    const paths: string[] = []
    const url = await listen((request, response) => {
      paths.push(request.url ?? '')
      const metadataUrl = `http://${request.headers.host}/custom-metadata`
      const status = request.url === '/mcp' ? 401 : 404
      response.writeHead(status, { 'www-authenticate': `Bearer resource_metadata="${metadataUrl}"` }).end()
    })

    expect(await gateway.add(url)).toMatchObject({ ok: false, error: 'failed' })

    expect(paths.slice(0, 2)).toEqual(['/mcp', '/custom-metadata'])
  })

  it('refuses to open an authorization URL that is not https or loopback http', async () => {
    const { gateway, openBrowser, startServer } = createFixture()
    const server = await startServer('Notes', { authorizationEndpoint: 'file:///etc/hosts' })

    expect(await gateway.add(server.mcpUrl)).toMatchObject({ ok: false, error: 'failed' })

    expect(openBrowser).not.toHaveBeenCalled()
  })
})

describe('a request that the server answers with 401', () => {
  async function setup() {
    const fixture = createFixture()
    const server = await fixture.startServer('Notes')
    const id = await addConnector(fixture.gateway, server)
    return { ...fixture, server, id }
  }

  it.each([
    ['the first request of a session', false],
    ['a request on an open session', true]
  ])('succeeds after exactly one refresh on %s', async (_, sessionIsOpen) => {
    const { gateway, server, id } = await setup()
    if (sessionIsOpen) await gateway.listTools(id)
    server.failNextMcpRequests(1)

    expect(await gateway.callTool(id, 'create_note', { title: 'a' })).toEqual(textResult({ title: 'a' }))

    expect(tokenRequests(server).map(({ body }) => body.grant_type)).toEqual(['authorization_code', 'refresh_token'])
    expect(server.calls).toHaveLength(1)
    expect(await gateway.list()).toMatchObject([{ state: 'connected' }])
  })

  it('refreshes once for concurrent calls', async () => {
    const { gateway, server, id } = await setup()
    await gateway.listTools(id)
    server.failNextMcpRequests(2)

    const results = await Promise.all([gateway.callTool(id, 'list_notes', {}), gateway.callTool(id, 'list_notes', {})])

    expect(results.map(({ ok }) => ok)).toEqual([true, true])
    expect(tokenRequests(server)).toHaveLength(2)
  })

  it('needs a new sign-in when the refresh is rejected, and reconnect restores the connector', async () => {
    const { gateway, server, id, secrets } = await setup()
    const changes = vi.fn()
    gateway.onChange(changes)
    server.rejectRefresh = true
    server.failNextMcpRequests(1)

    expect(await gateway.callTool(id, 'create_note', {})).toMatchObject({ ok: false, error: { kind: 'needs_reauth' } })
    expect(await gateway.list()).toMatchObject([{ id, state: 'needs_reauth' }])
    expect(changes).toHaveBeenCalledTimes(1)
    expect(server.calls).toEqual([])

    expect(await gateway.reconnect(id)).toEqual({ ok: true })

    expect(changes).toHaveBeenCalledTimes(3)
    expect(await gateway.list()).toMatchObject([{ id, state: 'connected' }])
    expect([...secrets.keys()]).toEqual([`mcp-connector:${id}`])
    expect(await gateway.callTool(id, 'list_notes', {})).toMatchObject({ ok: true })
  })

  it('recovers without a new sign-in when a later refresh succeeds', async () => {
    const { gateway, server, id, openBrowser } = await setup()
    server.rejectRefresh = true
    server.failNextMcpRequests(1)
    await gateway.listTools(id)
    expect(await gateway.list()).toMatchObject([{ state: 'needs_reauth' }])
    server.rejectRefresh = false
    server.failNextMcpRequests(1)

    expect(await gateway.listTools(id)).toMatchObject({ ok: true })

    expect(await gateway.list()).toMatchObject([{ state: 'connected' }])
    expect(openBrowser).toHaveBeenCalledTimes(1)
  })

  it('needs a new sign-in when the refreshed token is also rejected', async () => {
    const { gateway, server, id } = await setup()
    server.failNextMcpRequests(2)

    expect(await gateway.listTools(id)).toMatchObject({ ok: false, error: { kind: 'needs_reauth' } })

    expect(await gateway.list()).toMatchObject([{ state: 'needs_reauth' }])
    expect(tokenRequests(server)).toHaveLength(2)

    expect(await gateway.listTools(id)).toMatchObject({ ok: true })
    expect(await gateway.list()).toMatchObject([{ state: 'connected' }])
  })

  it('keeps its state when the refresh fails because of the network, and works again without a new sign-in', async () => {
    const { gateway, id, clock, openBrowser } = await setup()
    clock.now += TOKEN_LIFETIME_MS
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('fetch failed'))
    onTestFinished(() => vi.mocked(fetch).mockRestore())

    expect(await gateway.listTools(id)).toMatchObject({ ok: false, error: { kind: 'upstream_failed' } })
    expect(await gateway.list()).toMatchObject([{ state: 'connected' }])

    expect(await gateway.listTools(id)).toMatchObject({ ok: true })
    expect(openBrowser).toHaveBeenCalledTimes(1)
  })

  it('needs a new sign-in when the token expired and no refresh token is stored', async () => {
    const { gateway, id, clock, secrets } = await setup()
    for (const [key, value] of secrets) {
      const { tokens, ...rest } = JSON.parse(value)
      secrets.set(key, JSON.stringify({ ...rest, tokens: { ...tokens, refresh_token: undefined } }))
    }
    clock.now += TOKEN_LIFETIME_MS

    expect(await gateway.listTools(id)).toMatchObject({ ok: false, error: { kind: 'needs_reauth' } })
    expect(await gateway.list()).toMatchObject([{ state: 'needs_reauth' }])
  })

  describe('from a server without authorization', () => {
    async function rejectOnce() {
      const fixture = createFixture()
      const server = await fixture.startServer('Notes', { requireAuth: false })
      const id = await addConnector(fixture.gateway, server)
      server.failNextMcpRequests(1)
      expect(await fixture.gateway.listTools(id)).toMatchObject({ ok: false, error: { kind: 'needs_reauth' } })
      expect(await fixture.gateway.list()).toMatchObject([{ state: 'needs_reauth' }])
      return { ...fixture, server, id }
    }

    it('sets the state back to connected with the next successful call', async () => {
      const { gateway, id, openBrowser } = await rejectOnce()

      expect(await gateway.callTool(id, 'list_notes', {})).toMatchObject({ ok: true })

      expect(await gateway.list()).toMatchObject([{ state: 'connected' }])
      expect(openBrowser).not.toHaveBeenCalled()
    })

    it('sets the state back to connected with reconnect when the server offers no sign-in', async () => {
      const { gateway, id, openBrowser } = await rejectOnce()
      const realFetch = globalThis.fetch
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) =>
        String(input).includes('/.well-known/') ? new Response(null, { status: 404 }) : realFetch(input, init)
      )
      onTestFinished(() => vi.mocked(fetch).mockRestore())

      expect(await gateway.reconnect(id)).toEqual({ ok: true })

      expect(await gateway.list()).toMatchObject([{ state: 'connected' }])
      expect(openBrowser).not.toHaveBeenCalled()
    })
  })

  it('signs in on reconnect when a server that needed no authorization starts to ask for it', async () => {
    const { gateway, startServer } = createFixture()
    const server = await startServer('Notes', { requireAuth: false })
    const id = await addConnector(gateway, server)
    server.failNextMcpRequests(1)
    expect(await gateway.listTools(id)).toMatchObject({ ok: false, error: { kind: 'needs_reauth' } })

    expect(await gateway.reconnect(id)).toEqual({ ok: true })

    expect(server.tokenResponses).toHaveLength(1)
    expect(await gateway.list()).toMatchObject([{ state: 'connected' }])
  })

  it('signs in on reconnect when the server asks for it only on some calls', async () => {
    const { gateway, startServer } = createFixture()
    const server = await startServer('Notes', { requireAuth: false })
    const id = await addConnector(gateway, server)
    await gateway.listTools(id)
    server.failNextMcpRequests(1)
    expect(await gateway.callTool(id, 'create_note', {})).toMatchObject({ ok: false, error: { kind: 'needs_reauth' } })
    expect(await gateway.listTools(id)).toMatchObject({ ok: true })

    expect(await gateway.reconnect(id)).toEqual({ ok: true })

    expect(server.tokenResponses).toHaveLength(1)
  })
})

describe('an expired access token', () => {
  it('is refreshed before the request, and the new token replaces the old one in the secret store', async () => {
    const { gateway, startServer, clock, secrets } = createFixture()
    const server = await startServer('Notes')
    const id = await addConnector(gateway, server)
    clock.now += TOKEN_LIFETIME_MS

    expect(await gateway.listTools(id)).toMatchObject({ ok: true })

    const [first, second] = server.tokenResponses
    expect(server.tokenResponses).toHaveLength(2)
    const stored = [...secrets.values()].join('')
    expect(stored).toContain(second?.access_token)
    expect(stored).toContain(second?.refresh_token)
    expect(stored).not.toContain(first?.access_token)
  })
})

describe('callTool and listTools', () => {
  it('return a tool result with isError as a normal value', async () => {
    const { gateway, startServer } = createFixture()
    const server = await startServer('Notes', {
      tools: [
        {
          name: 'fail',
          handler: () => {
            throw new Error('no such note')
          }
        }
      ]
    })
    const id = await addConnector(gateway, server)

    expect(await gateway.callTool(id, 'fail', {})).toEqual({
      ok: true,
      value: { content: [{ type: 'text', text: 'Error: no such note' }], isError: true }
    })
  })

  it('report upstream_failed with the server message, without tokens', async () => {
    const { gateway, startServer } = createFixture()
    const server = await startServer('Notes')
    const id = await addConnector(gateway, server)
    const { access_token, refresh_token } = server.tokenResponses[0]!

    const result = await gateway.callTool(id, `${access_token} ${refresh_token}`, {})

    expect(result).toEqual({
      ok: false,
      error: { kind: 'upstream_failed', message: expect.stringContaining('Unknown tool: [redacted] [redacted]') }
    })
    expect(await gateway.list()).toMatchObject([{ state: 'connected' }])
  })

  it('report upstream_failed while the server is down and work again after it returns', async () => {
    const { gateway, startServer } = createFixture()
    const server = await startServer('Notes', { requireAuth: false })
    const id = await addConnector(gateway, server)
    await gateway.listTools(id)
    await server.close()

    expect(await gateway.listTools(id)).toMatchObject({ ok: false, error: { kind: 'upstream_failed' } })
    expect(await gateway.list()).toMatchObject([{ state: 'connected' }])

    await startServer('Notes', { requireAuth: false, port: Number(new URL(server.mcpUrl).port) })
    expect(await gateway.listTools(id)).toMatchObject({ ok: true })
  })

  it('report unknown_connector for an id that is not in the list', async () => {
    const { gateway } = createFixture()
    expect(await gateway.listTools('nope')).toMatchObject({ ok: false, error: { kind: 'unknown_connector' } })
    expect(await gateway.callTool('nope', 'x', {})).toMatchObject({ ok: false, error: { kind: 'unknown_connector' } })
  })
})

describe('reconnect', () => {
  async function pendingReconnect() {
    const fixture = createFixture()
    const server = await fixture.startServer('Notes')
    const id = await addConnector(fixture.gateway, server)
    const before = new Map(fixture.secrets)
    fixture.openBrowser.mockClear().mockImplementation(async () => {})
    const cancel = new AbortController()
    const result = fixture.gateway.reconnect(id, { signal: cancel.signal })
    await vi.waitFor(() => expect(fixture.openBrowser).toHaveBeenCalledTimes(1))
    return { ...fixture, server, id, before, cancel, result }
  }

  it('shows authorizing while it runs, and a cancel keeps the old credentials', async () => {
    const { gateway, secrets, before, cancel, result } = await pendingReconnect()
    expect(await gateway.list()).toMatchObject([{ state: 'authorizing' }])

    cancel.abort()

    expect(await result).toMatchObject({ ok: false, error: 'cancelled' })
    expect(await gateway.list()).toMatchObject([{ state: 'connected' }])
    expect(secrets).toEqual(before)
  })

  it('keeps the old credentials when the signal cancels after the sign-in', async () => {
    const { gateway, startServer, secrets, secretStore } = createFixture()
    const server = await startServer('Notes')
    const id = await addConnector(gateway, server)
    const before = new Map(secrets)
    let finishRead = (_value: string | undefined) => {}
    const read = vi
      .spyOn(secretStore, 'get')
      .mockReturnValueOnce(new Promise((resolve) => (finishRead = resolve)))
    const listing = gateway.listTools(id)
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1))
    const cancel = new AbortController()

    const result = gateway.reconnect(id, { signal: cancel.signal })
    await vi.waitFor(() => expect(server.tokenResponses).toHaveLength(2))
    await new Promise((resolve) => setTimeout(resolve, 50))
    cancel.abort()
    finishRead(before.get(`mcp-connector:${id}`))

    expect(await result).toMatchObject({ ok: false, error: 'cancelled' })
    expect(await listing).toMatchObject({ ok: true })
    expect(secrets).toEqual(before)
  })

  it('is cancelled by remove, which leaves no credentials', async () => {
    const { gateway, secrets, id, result } = await pendingReconnect()

    await gateway.remove(id)

    expect(await result).toMatchObject({ ok: false, error: 'cancelled' })
    expect(await gateway.list()).toEqual([])
    expect(secrets.size).toBe(0)
  })

  it('fails for an unknown id', async () => {
    const { gateway } = createFixture()
    expect(await gateway.reconnect('nope')).toMatchObject({ ok: false, error: 'failed' })
  })
})

describe('the connector list', () => {
  it('reloads in a new gateway, which uses the stored credentials', async () => {
    const { gateway, startServer, createGateway, openBrowser } = createFixture()
    const server = await startServer('Notes', { title: 'Team Notes' })
    const id = await addConnector(gateway, server)

    const restarted = createGateway()

    expect(await restarted.list()).toEqual([{ id, name: 'Team Notes', url: server.mcpUrl, state: 'connected' }])
    expect(await restarted.callTool(id, 'list_notes', {})).toMatchObject({ ok: true })
    expect(openBrowser).toHaveBeenCalledTimes(1)
  })

  it('loses the entry and its credentials on remove', async () => {
    const { gateway, startServer, createGateway, secrets, disk } = createFixture()
    const notes = await addConnector(gateway, await startServer('Notes'))
    const tasks = await addConnector(gateway, await startServer('Tasks'))
    const changes = vi.fn()
    gateway.onChange(changes)

    await gateway.remove(notes)

    expect(changes).toHaveBeenCalledTimes(1)
    expect([...secrets.keys()]).toEqual([`mcp-connector:${tasks}`])
    expect(JSON.parse(disk.connectors)).toMatchObject([{ id: tasks }])
    expect(await gateway.list()).toMatchObject([{ id: tasks }])
    expect(await createGateway().list()).toMatchObject([{ id: tasks }])
    expect(await gateway.listTools(notes)).toMatchObject({ ok: false, error: { kind: 'unknown_connector' } })
  })

  it('keeps a usable connector when remove cannot save the list', async () => {
    const { gateway, startServer, connectorStore, secrets, disk } = createFixture()
    const id = await addConnector(gateway, await startServer('Notes'))
    const before = { secrets: new Map(secrets), disk: disk.connectors }
    vi.spyOn(connectorStore, 'save').mockRejectedValueOnce(new Error('disk full'))

    await expect(gateway.remove(id)).rejects.toThrow('disk full')

    expect({ secrets, disk: disk.connectors }).toEqual(before)
    expect(await gateway.list()).toMatchObject([{ id, state: 'connected' }])
    expect(await gateway.listTools(id)).toMatchObject({ ok: true })

    await gateway.remove(id)
    expect(await gateway.list()).toEqual([])
    expect(secrets.size).toBe(0)
  })

  it('keeps a usable connector when remove cannot delete the credentials', async () => {
    const { gateway, startServer, secretStore, disk } = createFixture()
    const id = await addConnector(gateway, await startServer('Notes'))
    const before = disk.connectors
    vi.spyOn(secretStore, 'delete').mockRejectedValueOnce(new Error('locked'))

    await expect(gateway.remove(id)).rejects.toThrow('credentials could not be deleted')

    expect(disk.connectors).toBe(before)
    expect(await gateway.listTools(id)).toMatchObject({ ok: true })
  })

  it('does not send stored credentials to another URL', async () => {
    const { gateway, startServer, createGateway, disk } = createFixture()
    const server = await startServer('Notes')
    const id = await addConnector(gateway, server)
    const authorizationHeaders: (string | undefined)[] = []
    const url = await startWebServer(401, 'text/plain', '', (headers) => authorizationHeaders.push(headers.authorization))
    disk.connectors = disk.connectors.replace(server.mcpUrl, url)

    expect(await createGateway().listTools(id)).toMatchObject({ ok: false, error: { kind: 'needs_reauth' } })

    expect(authorizationHeaders).toEqual([undefined])
  })

  it('is loaded again after a failed load', async () => {
    const { startServer, createGateway, gateway, connectorStore } = createFixture()
    await addConnector(gateway, await startServer('Notes'))
    vi.spyOn(connectorStore, 'load').mockRejectedValueOnce(new Error('unreadable'))
    const restarted = createGateway()

    await expect(restarted.list()).rejects.toThrow('unreadable')

    expect(await restarted.list()).toHaveLength(1)
  })

  it('notifies onChange listeners until they unsubscribe', async () => {
    const { gateway, startServer } = createFixture()
    const changes = vi.fn()
    const unsubscribe = gateway.onChange(changes)
    const id = await addConnector(gateway, await startServer('Notes'))
    expect(changes).toHaveBeenCalledTimes(1)
    await gateway.listTools(id)
    expect(changes).toHaveBeenCalledTimes(1)

    unsubscribe()
    await gateway.remove(id)

    expect(changes).toHaveBeenCalledTimes(1)
  })
})

describe('tokens', () => {
  it.each([
    ['json', 'needs_reauth', 'needs_reauth'],
    ['text', 'upstream_failed', 'connected']
  ] as const)('do not leak when the token endpoint quotes them in a %s error', async (format, kind, state) => {
    const { gateway, startServer, clock, outputs } = createFixture()
    const server = await startServer('Notes')
    const id = await addConnector(gateway, server)
    server.rejectRefresh = true
    server.tokenErrorFormat = format
    clock.now += TOKEN_LIFETIME_MS

    expect(await gateway.listTools(id)).toMatchObject({ ok: false, error: { kind } })

    expect(await gateway.list()).toMatchObject([{ state }])
    expect(outputs.join('\n')).toContain('token refresh failed (OAuth error')
  })

  it('do not leak when the server quotes them in a failed answer', async () => {
    const { gateway, startServer } = createFixture()
    const server = await startServer('Notes')
    const id = await addConnector(gateway, server)
    server.echoTokenInNextMcpRequest()

    expect(await gateway.listTools(id)).toEqual({
      ok: false,
      error: { kind: 'upstream_failed', message: '"Notes" did not complete the request: HTTP 500' }
    })
  })

  it('do not leak when the secret store quotes them in an error', async () => {
    const { gateway, startServer, secrets, secretStore, outputs } = createFixture()
    const server = await startServer('Notes')
    vi.spyOn(secretStore, 'set').mockImplementationOnce(async (_, value) => {
      throw new Error(`cannot write ${value}`)
    })

    expect(await gateway.add(server.mcpUrl)).toMatchObject({
      ok: false,
      error: 'failed',
      message: expect.stringMatching(/cannot write .*\[redacted\]/)
    })

    const id = await addConnector(gateway, server)
    const stored = [...secrets.values()].join('')
    expect(stored).toContain(server.clientSecrets.at(-1))
    vi.spyOn(secretStore, 'get').mockRejectedValueOnce(new Error(`cannot read ${stored}`))
    await gateway.listTools(id)
    expect(outputs.join('\n')).toContain('could not read the stored credentials (Error)')
  })

  it('appear in no returned value and no log line across the life of a connector', async () => {
    const { gateway, startServer, clock, issuedSecrets, leakedSecrets, outputs, record } = createFixture()
    const server: FakeMcpServer = await startServer('Notes')
    const id = await addConnector(gateway, server)
    await gateway.callTool(id, 'create_note', { title: 'a' })
    clock.now += TOKEN_LIFETIME_MS
    await gateway.listTools(id)
    server.rejectRefresh = true
    server.failNextMcpRequests(1)
    await gateway.listTools(id)
    await gateway.list()
    await gateway.reconnect(id)
    await gateway.remove(id)

    expect(server.tokenResponses).toHaveLength(3)
    expect(issuedSecrets().length).toBeGreaterThanOrEqual(8)
    expect(outputs.join('\n')).toContain(`${id}: authorization complete`)
    expect(leakedSecrets()).toEqual([])

    const outputCount = outputs.length
    record(server.tokenResponses[0]!.access_token)
    expect(leakedSecrets()).toEqual([server.tokenResponses[0]!.access_token])
    outputs.length = outputCount
  })
})

function startWebServer(
  status: number,
  contentType: string,
  body: string,
  onRequest: (headers: { authorization?: string }) => void = () => {}
): Promise<string> {
  return listen((request, response) => {
    onRequest(request.headers)
    response.writeHead(status, { 'content-type': contentType }).end(body)
  })
}

function startSilentServer(onRequest: () => void): Promise<string> {
  return listen(() => onRequest())
}

function redirectUrlOf(authorizationUrl: string): string {
  return new URL(authorizationUrl).searchParams.get('redirect_uri')!
}
