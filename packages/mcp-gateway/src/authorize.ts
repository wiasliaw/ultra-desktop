import {
  auth,
  type FetchLike,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens
} from '@modelcontextprotocol/client'
import { randomBytes } from 'node:crypto'
import { expiresAt, type Credentials } from './credentials.ts'
import { GatewayFailure } from './errors.ts'
import { startLoopbackReceiver } from './loopback.ts'
import { isHttpsOrLoopback } from './urls.ts'

const CLIENT_NAME = 'Ultra Desktop'

export interface AuthorizationChallenge {
  readonly resourceMetadataUrl?: URL
  readonly scope?: string
}

export class AuthorizationDenied extends GatewayFailure {
  constructor() {
    super('access was denied in the browser')
  }
}

export async function authorize(options: {
  readonly serverUrl: string
  readonly challenge: AuthorizationChallenge
  readonly openBrowser: (url: string) => Promise<void>
  readonly now: () => number
  readonly signal: AbortSignal
}): Promise<Credentials> {
  const { serverUrl, challenge, openBrowser, now, signal } = options
  const state = randomBytes(16).toString('base64url')
  const receiver = await startLoopbackReceiver(state, signal)
  try {
    const flow = createFlowProvider(receiver.redirectUrl, state, openBrowser)
    const fetchFn: FetchLike = (url, init) => fetch(url, { ...init, signal })
    const request = { serverUrl, ...challenge, fetchFn }
    await auth(flow.provider, request)
    const callback = await receiver.callback
    if (callback.kind === 'denied') throw new AuthorizationDenied()
    if (callback.kind === 'error') throw new GatewayFailure('the authorization server reported an error')
    await auth(flow.provider, { ...request, authorizationCode: callback.code, iss: callback.iss })
    const { client, tokens, discovery, resource } = flow.saved
    if (!client || !tokens || !discovery) {
      throw new GatewayFailure('the authorization finished without a client, a token or discovery data')
    }
    return {
      serverUrl,
      client,
      tokens,
      expiresAt: expiresAt(tokens, now()),
      authorizationServerUrl: discovery.authorizationServerUrl,
      authorizationServerMetadata: discovery.authorizationServerMetadata,
      resource
    }
  } finally {
    receiver.close()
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
    clientMetadata: {
      client_name: CLIENT_NAME,
      redirect_uris: [redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_method: 'none'
    },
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
      if (!isHttpsOrLoopback(url)) throw new GatewayFailure(`refusing to open a ${url.protocol} authorization URL`)
      await openBrowser(url.href)
    },
    saveCodeVerifier: (codeVerifier) => {
      saved.codeVerifier = codeVerifier
    },
    codeVerifier: () => {
      if (!saved.codeVerifier) throw new GatewayFailure('no PKCE code verifier for this authorization')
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
