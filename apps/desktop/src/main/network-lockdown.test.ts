import { describe, expect, it } from 'vitest'
import { isAllowedRequest } from './network-lockdown'

describe('isAllowedRequest', () => {
  it.each(['https://example.com/', 'http://127.0.0.1:8080/steal', 'ws://example.com/', 'wss://example.com/', 'ftp://example.com/', 'file://server/share/page.html', 'not a url'])(
    'blocks %s in a packaged app',
    (url) => {
      expect(isAllowedRequest(url, undefined)).toBe(false)
    }
  )

  it.each(['file:///app/index.html', 'artifact://id/', 'server://page/', 'data:text/plain,x', 'blob:null/1', 'devtools://devtools/x'])('allows %s', (url) => {
    expect(isAllowedRequest(url, undefined)).toBe(true)
  })

  it('allows only the dev server origin when one is set', () => {
    const dev = 'http://localhost:5173'
    expect(isAllowedRequest('http://localhost:5173/src/main.tsx', dev)).toBe(true)
    expect(isAllowedRequest('ws://localhost:5173/', dev)).toBe(true)
    expect(isAllowedRequest('http://localhost:5174/', dev)).toBe(false)
    expect(isAllowedRequest('https://localhost:5173/', dev)).toBe(false)
    expect(isAllowedRequest('http://example.com/', dev)).toBe(false)
  })
})
