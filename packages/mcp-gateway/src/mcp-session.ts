import { Client, StreamableHTTPClientTransport, type FetchLike } from '@modelcontextprotocol/client'

export const REQUEST_TIMEOUT_MS = 30_000

export async function openSession(url: string, fetchFn: FetchLike, signal?: AbortSignal): Promise<Client> {
  const client = new Client({ name: 'ultra-desktop', title: 'Ultra Desktop', version: '0.0.0' })
  const transport = new StreamableHTTPClientTransport(new URL(url), { fetch: withoutIdleStream(fetchFn) })
  await client.connect(transport, { signal, timeout: REQUEST_TIMEOUT_MS })
  return client
}

export function withBearer(init: RequestInit | undefined, token: string | undefined): RequestInit {
  const headers = new Headers(init?.headers)
  if (token !== undefined) headers.set('authorization', `Bearer ${token}`)
  return { ...init, headers }
}

// The SDK opens a GET stream for server notifications after the handshake. Nothing reads them,
// and 405 is the answer of a server that offers no such stream.
function withoutIdleStream(fetchFn: FetchLike): FetchLike {
  return async (url, init) => {
    const isIdleStream = init?.method === 'GET' && !new Headers(init.headers).has('last-event-id')
    return isIdleStream ? new Response(null, { status: 405 }) : fetchFn(url, init)
  }
}
