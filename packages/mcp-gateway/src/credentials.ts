import {
  OAuthError,
  OAuthErrorCode,
  refreshAuthorization,
  type AuthorizationServerMetadata,
  type OAuthTokens,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens
} from '@modelcontextprotocol/client'
import { describe, GatewayFailure, messageOf } from './errors.ts'
import type { SecretStore } from './secret-store.ts'
import type { Logger } from './types.ts'

export interface Credentials {
  readonly serverUrl: string
  readonly client: StoredOAuthClientInformation
  readonly tokens: StoredOAuthTokens
  readonly expiresAt?: number
  readonly authorizationServerUrl: string
  readonly authorizationServerMetadata?: AuthorizationServerMetadata
  readonly resource?: string
}

export interface CredentialStore {
  load(): Promise<Credentials | undefined>
  save(credentials: Credentials): Promise<void>
  clear(): Promise<void>
}

const EXPIRY_MARGIN_MS = 60_000
const REFRESH_TIMEOUT_MS = 30_000
const TEMPORARY_OAUTH_ERRORS = new Set<string>([
  OAuthErrorCode.ServerError,
  OAuthErrorCode.TemporarilyUnavailable,
  OAuthErrorCode.TooManyRequests
])

class NoRefreshToken extends GatewayFailure {
  constructor() {
    super('no refresh token is stored')
  }
}

export function createCredentialStore(
  secretStore: SecretStore,
  { id, url }: { readonly id: string; readonly url: string },
  log: Logger
): CredentialStore {
  const key = `mcp-connector:${id}`
  return {
    async load() {
      let raw: string | undefined
      try {
        raw = await secretStore.get(key)
      } catch (error) {
        log.warn(`${id}: could not read the stored credentials (${describe(error)})`)
        return undefined
      }
      if (raw === undefined) return undefined
      const credentials = parseCredentials(raw)
      if (credentials?.serverUrl !== url) {
        log.warn(`${id}: the stored credentials do not belong to this server; ignoring them`)
        return undefined
      }
      return credentials
    },
    async save(credentials) {
      try {
        await secretStore.set(key, JSON.stringify(credentials))
      } catch (error) {
        throw new GatewayFailure(`the credentials could not be stored: ${withoutSecrets(messageOf(error), credentials)}`)
      }
    },
    clear: () => secretStore.delete(key)
  }
}

export function expiresAt(tokens: OAuthTokens, now: number): number | undefined {
  return tokens.expires_in === undefined ? undefined : now + tokens.expires_in * 1000
}

export function isExpired(credentials: Credentials, now: number): boolean {
  return credentials.expiresAt !== undefined && now >= credentials.expiresAt - EXPIRY_MARGIN_MS
}

export async function refreshCredentials(credentials: Credentials, now: () => number): Promise<Credentials> {
  const refreshToken = credentials.tokens.refresh_token
  if (!refreshToken) throw new NoRefreshToken()
  const tokens = await refreshAuthorization(credentials.authorizationServerUrl, {
    metadata: credentials.authorizationServerMetadata,
    clientInformation: credentials.client,
    refreshToken,
    resource: credentials.resource,
    fetchFn: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS) })
  })
  return {
    ...credentials,
    tokens: { ...tokens, issuer: credentials.tokens.issuer },
    expiresAt: expiresAt(tokens, now())
  }
}

export function isRefreshRejected(error: unknown): boolean {
  if (error instanceof NoRefreshToken) return true
  return error instanceof OAuthError && !TEMPORARY_OAUTH_ERRORS.has(error.code)
}

export function withoutSecrets(text: string, { client, tokens }: Credentials): string {
  return [tokens.access_token, tokens.refresh_token, client.client_secret]
    .flatMap((secret) => (secret ? [secret] : []))
    .reduce((redacted, secret) => redacted.replaceAll(secret, '[redacted]'), text)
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
    typeof value.serverUrl !== 'string' ||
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
