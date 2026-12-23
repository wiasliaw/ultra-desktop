import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

export type AuthorizationCallback =
  | { readonly kind: 'code'; readonly code: string; readonly iss: string | undefined }
  | { readonly kind: 'denied' }
  | { readonly kind: 'error' }

export interface LoopbackReceiver {
  readonly redirectUrl: string
  readonly callback: Promise<AuthorizationCallback>
  close(): void
}

const DONE_PAGE =
  '<!doctype html><meta charset="utf-8"><title>Ultra Desktop</title><p>You can close this tab and return to Ultra Desktop.</p>'

export async function startLoopbackReceiver(expectedState: string, signal: AbortSignal): Promise<LoopbackReceiver> {
  let settle: (callback: AuthorizationCallback) => void = () => {}
  let fail: (reason: unknown) => void = () => {}
  const callback = new Promise<AuthorizationCallback>((resolve, reject) => {
    settle = resolve
    fail = reject
  })
  callback.catch(() => {})

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (request.method !== 'GET' || url.pathname !== '/callback') {
      response.writeHead(404).end()
      return
    }
    if (url.searchParams.get('state') !== expectedState) {
      response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('Unexpected authorization response.')
      return
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(DONE_PAGE)
    settle(parseCallback(url.searchParams))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })

  const onAbort = () => fail(signal.reason)
  signal.addEventListener('abort', onAbort, { once: true })
  if (signal.aborted) onAbort()

  const { port } = server.address() as AddressInfo
  return {
    redirectUrl: `http://127.0.0.1:${port}/callback`,
    callback,
    close() {
      signal.removeEventListener('abort', onAbort)
      server.close()
      server.closeAllConnections()
    }
  }
}

function parseCallback(params: URLSearchParams): AuthorizationCallback {
  const code = params.get('code')
  if (code) return { kind: 'code', code, iss: params.get('iss') ?? undefined }
  return { kind: params.get('error') === 'access_denied' ? 'denied' : 'error' }
}
