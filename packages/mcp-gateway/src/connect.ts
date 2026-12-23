import {
  discoverOAuthServerInfo,
  extractWWWAuthenticateParams,
  SdkHttpError,
  type FetchLike,
  type Implementation
} from '@modelcontextprotocol/client'
import { authorize, type AuthorizationChallenge } from './authorize.ts'
import type { Credentials } from './credentials.ts'
import { describe, GatewayFailure } from './errors.ts'
import { openSession, withBearer } from './mcp-session.ts'

export interface Connection {
  readonly serverInfo: Implementation | undefined
  readonly credentials: Credentials | undefined
}

export class Unreachable extends GatewayFailure {
  constructor(serverUrl: string, cause: unknown) {
    super(`no MCP server answered at ${new URL(serverUrl).host} (${describe(cause)})`)
  }
}

class AuthorizationRequired extends Error {
  readonly challenge: AuthorizationChallenge

  constructor(challenge: AuthorizationChallenge) {
    super('the server requires authorization')
    this.challenge = challenge
  }
}

export async function connectToServer(options: {
  readonly serverUrl: string
  readonly forceAuthorization: boolean
  readonly openBrowser: (url: string) => Promise<void>
  readonly now: () => number
  readonly signal: AbortSignal
}): Promise<Connection> {
  const { serverUrl, forceAuthorization, signal } = options
  const anonymous = await identifyAnonymously(serverUrl, signal)
  if (!anonymous.challenge && !(forceAuthorization && (await offersSignIn(serverUrl, signal)))) {
    return { serverInfo: anonymous.serverInfo, credentials: undefined }
  }
  const { challenge = {} } = anonymous
  const credentials = await authorize({ ...options, challenge })
  const bearerFetch: FetchLike = (url, init) => fetch(url, withBearer(init, credentials.tokens.access_token))
  try {
    return { serverInfo: await identifyServer(serverUrl, bearerFetch, signal), credentials }
  } catch (error) {
    if (error instanceof SdkHttpError && error.status === 401) {
      throw new GatewayFailure('the server rejected the new access token')
    }
    throw new Unreachable(serverUrl, error)
  }
}

async function identifyAnonymously(
  serverUrl: string,
  signal: AbortSignal
): Promise<{ readonly serverInfo?: Implementation; readonly challenge?: AuthorizationChallenge }> {
  try {
    return { serverInfo: await identifyServer(serverUrl, anonymousFetch, signal) }
  } catch (error) {
    if (error instanceof AuthorizationRequired) return { challenge: error.challenge }
    throw new Unreachable(serverUrl, error)
  }
}

async function offersSignIn(serverUrl: string, signal: AbortSignal): Promise<boolean> {
  const fetchFn: FetchLike = (url, init) => fetch(url, { ...init, signal })
  const info = await discoverOAuthServerInfo(serverUrl, { fetchFn })
  return info.resourceMetadata !== undefined || info.authorizationServerMetadata !== undefined
}

const anonymousFetch: FetchLike = async (url, init) => {
  const response = await fetch(url, init)
  if (response.status !== 401) return response
  const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(response)
  await response.body?.cancel()
  throw new AuthorizationRequired({ resourceMetadataUrl, scope })
}

async function identifyServer(
  serverUrl: string,
  fetchFn: FetchLike,
  signal: AbortSignal
): Promise<Implementation | undefined> {
  const client = await openSession(serverUrl, fetchFn, signal)
  const serverInfo = client.getServerVersion()
  await client.close()
  return serverInfo
}
