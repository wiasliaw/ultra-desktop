import type { Session, WebContents } from 'electron'
import { ARTIFACT_SCHEME } from './artifact-document'

const LOCAL_SCHEMES = new Set(['file:', 'devtools:', 'data:', 'blob:', 'about:', `${ARTIFACT_SCHEME}:`])

// Nothing that renders in the app window talks to the network: the main
// process holds every connection. One rule for the whole session leaves no
// gap for an artifact to find.
export function isAllowedRequest(url: string, devServerOrigin: string | undefined): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (LOCAL_SCHEMES.has(parsed.protocol)) return true
  if (devServerOrigin === undefined) return false
  const dev = new URL(devServerOrigin)
  const isDevProtocol = parsed.protocol === dev.protocol || parsed.protocol === (dev.protocol === 'https:' ? 'wss:' : 'ws:')
  return isDevProtocol && parsed.host === dev.host
}

export async function lockDownSession(session: Session, devServerOrigin: string | undefined): Promise<void> {
  session.webRequest.onBeforeRequest((details, respond) => {
    respond({ cancel: !isAllowedRequest(details.url, devServerOrigin) })
  })
  session.setPermissionRequestHandler((_webContents, _permission, respond) => respond(false))
  session.setPermissionCheckHandler(() => false)
  // A dead proxy stops what the request filter never sees: DNS lookups and
  // WebRTC, which then has no route that is not proxied. Chromium skips the
  // proxy for loopback addresses unless <-loopback> takes that exception away.
  await session.setProxy({
    proxyRules: 'http://127.0.0.1:1',
    proxyBypassRules: ['<-loopback>', ...(devServerOrigin === undefined ? [] : [new URL(devServerOrigin).host])].join(';')
  })
}

export function lockDownWebContents(contents: WebContents, appUrl: string): void {
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.on('will-frame-navigate', (event) => {
    const { url, frame } = event
    const isMainFrame = frame === contents.mainFrame
    if (isMainFrame ? url !== appUrl : !url.startsWith(`${ARTIFACT_SCHEME}://`)) event.preventDefault()
  })
  contents.on('will-attach-webview', (event) => event.preventDefault())
}
