import {
  auth,
  OAuthError,
  refreshAuthorization,
  type AuthorizationServerMetadata,
  type FetchLike,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type OAuthTokens,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens
} from '@modelcontextprotocol/client'
import { randomBytes } from 'node:crypto'
import { startLoopbackReceiver } from './loopback.ts'
import type { SecretStore } from './secret-store.ts'

export interface ConnectorDefinition<Id extends string = string> {
  readonly id: Id
  readonly url: string
  readonly scopes: readonly string[]
}

export type ConnectorState = 'disconnected' | 'authorizing' | 'connected' | 'needs_reauth'

export type ConnectError = 'cancelled' | 'timed_out' | 'denied' | 'failed'

export type ConnectResult = { readonly ok: true } | { readonly ok: false; readonly error: ConnectError }

export interface Logger {
  info(message: string): void
  warn(message: string): void
}

export interface McpGatewayOptions<Id extends string> {
  readonly connectors: { readonly [K in Id]: ConnectorDefinition<K> }
  readonly secretStore: SecretStore
  readonly openBrowser: (url: string) => Promise<void>
  readonly log: Logger
  readonly now?: () => number
}

export interface McpGateway<Id extends string> {
  status(connectorId: Id): Promise<ConnectorState>
  connect(connectorId: Id): Promise<ConnectResult>
  accessToken(connectorId: Id): Promise<string | undefined>
  disconnect(connectorId: Id): Promise<void>
}

interface Credentials {
  readonly client: StoredOAuthClientInformation
  readonly tokens: StoredOAuthTokens
  readonly expiresAt?: number
  readonly authorizationServerUrl: string
  readonly authorizationServerMetadata?: AuthorizationServerMetadata
  readonly resource?: string
}

interface ConnectorRuntime {
  flow: { readonly promise: Promise<ConnectResult>; readonly cancel: AbortController } | undefined
  needsReauth: boolean
  queue: Promise<unknown>
}

const CLIENT_NAME = 'Ultra Desktop'
const AUTHORIZATION_TIMEOUT_MS = 5 * 60_000
const EXPIRY_MARGIN_MS = 60_000
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

class AuthorizationDenied extends Error {
  override name = 'AuthorizationDenied'
}

export function createMcpGateway<Id extends string>(options: McpGatewayOptions<Id>): McpGateway<Id> {
  const { connectors, secretStore, openBrowser, log, now = Date.now } = options
  const runtimes = new Map<Id, ConnectorRuntime>()

  function runtime(id: Id): ConnectorRuntime {
    let entry = runtimes.get(id)
    if (!entry) {
      entry = { flow: undefined, needsReauth: false, queue: Promise.resolve() }
      runtimes.set(id, entry)
    }
    return entry
  }

  function exclusive<T>(id: Id, task: () => Promise<T>): Promise<T> {
    const entry = runtime(id)
    const result = entry.queue.then(task)
    entry.queue = result.catch(() => undefined)
    return result
  }

  function expiresAt(tokens: OAuthTokens): number | undefined {
    return tokens.expires_in === undefined ? undefined : now() + tokens.expires_in * 1000
  }

  async function load(id: Id): Promise<Credentials | undefined> {
    try {
      const raw = await secretStore.get(storeKey(id))
      if (raw === undefined) return undefined
      const credentials = parseCredentials(raw)
      if (!credentials) log.warn(`${id}: stored credentials have an unknown shape; ignoring them`)
      return credentials
    } catch (error) {
      log.warn(`${id}: could not read stored credentials (${describe(error)})`)
      return undefined
    }
  }

  async function authorize(connector: ConnectorDefinition, signal: AbortSignal): Promise<Credentials> {
    const state = randomBytes(16).toString('base64url')
    const receiver = await startLoopbackReceiver(state, signal)
    try {
      const flow = createFlowProvider(receiver.redirectUrl, state, openBrowser)
      const fetchFn: FetchLike = (url, init) => fetch(url, { ...init, signal })
      const request = { serverUrl: connector.url, scope: connector.scopes.join(' '), fetchFn }
      await auth(flow.provider, request)
      const callback = await receiver.callback
      if (callback.kind === 'error') throw new AuthorizationDenied()
      await auth(flow.provider, { ...request, authorizationCode: callback.code, iss: callback.iss })
      const { client, tokens, discovery, resource } = flow.saved
      if (!client || !tokens || !discovery) throw new Error('authorization finished without client, tokens or discovery state')
      return {
        client,
        tokens,
        expiresAt: expiresAt(tokens),
        authorizationServerUrl: discovery.authorizationServerUrl,
        authorizationServerMetadata: discovery.authorizationServerMetadata,
        resource
      }
    } finally {
      receiver.close()
    }
  }

  async function runConnect(id: Id, cancel: AbortController): Promise<ConnectResult> {
    const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(AUTHORIZATION_TIMEOUT_MS)])
    log.info(`${id}: starting authorization`)
    try {
      const credentials = await authorize(connectors[id], signal)
      const committed = await exclusive(id, async () => {
        if (cancel.signal.aborted) return false
        await secretStore.set(storeKey(id), JSON.stringify(credentials))
        runtime(id).needsReauth = false
        return true
      })
      if (!committed) {
        log.info(`${id}: authorization cancelled`)
        return { ok: false, error: 'cancelled' }
      }
      log.info(`${id}: authorization complete`)
      return { ok: true }
    } catch (error) {
      const reason: ConnectError =
        error instanceof AuthorizationDenied
          ? 'denied'
          : cancel.signal.aborted
            ? 'cancelled'
            : signal.aborted
              ? 'timed_out'
              : 'failed'
      log.warn(`${id}: authorization ${reason} (${describe(error)})`)
      return { ok: false, error: reason }
    }
  }

  async function refresh(id: Id, credentials: Credentials): Promise<Credentials | undefined> {
    const refreshToken = credentials.tokens.refresh_token
    if (!refreshToken) {
      log.warn(`${id}: access token expired and no refresh token is stored; re-authorization needed`)
      return undefined
    }
    log.info(`${id}: access token expired; refreshing`)
    try {
      const tokens = await refreshAuthorization(credentials.authorizationServerUrl, {
        metadata: credentials.authorizationServerMetadata,
        clientInformation: credentials.client,
        refreshToken,
        resource: credentials.resource
      })
      const refreshed: Credentials = {
        ...credentials,
        tokens: { ...tokens, issuer: credentials.tokens.issuer },
        expiresAt: expiresAt(tokens)
      }
      await secretStore.set(storeKey(id), JSON.stringify(refreshed))
      log.info(`${id}: access token refreshed`)
      return refreshed
    } catch (error) {
      log.warn(`${id}: token refresh failed (${describe(error)}); re-authorization needed`)
      return undefined
    }
  }

  return {
    async status(id) {
      const entry = runtime(id)
      if (entry.flow) return 'authorizing'
      if (entry.needsReauth) return 'needs_reauth'
      return (await load(id)) ? 'connected' : 'disconnected'
    },

    connect(id) {
      const entry = runtime(id)
      if (entry.flow) return entry.flow.promise
      const cancel = new AbortController()
      const promise = runConnect(id, cancel).finally(() => {
        entry.flow = undefined
      })
      entry.flow = { promise, cancel }
      return promise
    },

    accessToken(id) {
      return exclusive(id, async () => {
        const credentials = await load(id)
        if (!credentials) return undefined
        if (credentials.expiresAt === undefined || now() < credentials.expiresAt - EXPIRY_MARGIN_MS) {
          return credentials.tokens.access_token
        }
        const refreshed = await refresh(id, credentials)
        runtime(id).needsReauth = refreshed === undefined
        return refreshed?.tokens.access_token
      })
    },

    async disconnect(id) {
      const entry = runtime(id)
      const flow = entry.flow
      flow?.cancel.abort()
      await flow?.promise
      await exclusive(id, () => secretStore.delete(storeKey(id)))
      entry.needsReauth = false
      log.info(`${id}: disconnected; stored credentials deleted`)
    }
  }
}

function createFlowProvider(redirectUrl: string, state: string, openBrowser: (url: string) => Promise<void>) {
  const saved: {
    client?: StoredOAuthClientInformation
    tokens?: StoredOAuthTokens
    codeVerifier?: string
    discovery?: OAuthDiscoveryState
    resource?: string
  } = {}
  const provider: OAuthClientProvider = {
    redirectUrl,
    clientMetadata: { client_name: CLIENT_NAME, redirect_uris: [redirectUrl], token_endpoint_auth_method: 'none' },
    state: () => state,
    clientInformation: () => saved.client,
    saveClientInformation: (client) => {
      saved.client = client
    },
    tokens: () => saved.tokens,
    saveTokens: (tokens) => {
      saved.tokens = tokens
    },
    redirectToAuthorization: async (url) => {
      if (!isBrowserSafe(url)) throw new Error(`refusing to open a ${url.protocol} authorization URL`)
      await openBrowser(url.href)
    },
    saveCodeVerifier: (codeVerifier) => {
      saved.codeVerifier = codeVerifier
    },
    codeVerifier: () => {
      if (!saved.codeVerifier) throw new Error('no PKCE code verifier for this authorization')
      return saved.codeVerifier
    },
    saveDiscoveryState: (discovery) => {
      saved.discovery = discovery
    },
    discoveryState: () => saved.discovery,
    saveResourceUrl: (resource) => {
      saved.resource = resource
    }
  }
  return { provider, saved }
}

function isBrowserSafe(url: URL): boolean {
  return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))
}

function storeKey(id: string): string {
  return `mcp-connector:${id}`
}

function parseCredentials(raw: string): Credentials | undefined {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (
    !isRecord(value) ||
    !isRecord(value.client) ||
    !isRecord(value.tokens) ||
    typeof value.client.client_id !== 'string' ||
    typeof value.tokens.access_token !== 'string' ||
    typeof value.authorizationServerUrl !== 'string'
  ) {
    return undefined
  }
  return value as unknown as Credentials
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function describe(error: unknown): string {
  if (error instanceof OAuthError) return `OAuth error ${error.code}`
  if (error instanceof Error) return `${error.name}: ${error.message}`
  return 'unknown error'
}
