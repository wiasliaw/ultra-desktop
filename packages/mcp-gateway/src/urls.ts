const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

export function isHttpsOrLoopback(url: URL): boolean {
  return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))
}

export function parseServerUrl(input: string): string | undefined {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return undefined
  }
  if (!isHttpsOrLoopback(url) || url.username || url.password) return undefined
  url.hash = ''
  return url.href
}

export function isSameServer(a: string, b: string): boolean {
  return withoutTrailingSlash(a) === withoutTrailingSlash(b)
}

function withoutTrailingSlash(href: string): string {
  const url = new URL(href)
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}${url.search}`
}
