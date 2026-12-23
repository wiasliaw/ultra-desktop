import { extractWWWAuthenticateParams, SdkHttpError, type FetchLike, type Implementation } from '@modelcontextprotocol/client'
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
  let challenge: AuthorizationChallenge = {}
  try {
    const serverInfo = await identifyServer(serverUrl, anonymousFetch, signal)
    if (!forceAuthorization) return { serverInfo, credentials: undefined }
  } catch (error) {
    if (!(error instanceof AuthorizationRequired)) throw new Unreachable(serverUrl, error)
    challenge = error.challenge
  }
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
