import type { CommandLine, Session, WebContents } from 'electron'
import { ARTIFACT_SCHEME } from './artifact-document'
import { SERVER_SCHEME } from './server-document'

const LOCAL_SCHEMES = new Set(['devtools:', 'data:', 'blob:', 'about:', `${ARTIFACT_SCHEME}:`, `${SERVER_SCHEME}:`])

// A page can make Chromium look up a host name without any request, for
// example with <link rel="dns-prefetch">. The lookup goes to the resolver of
// the system, past the request filter and the proxy, and the name itself can
// carry data out. Nothing that renders in the window needs a name: the main
// process makes every connection with Node, which these rules do not touch.
// Call this before the app is ready.
export function blockNameResolution(commandLine: CommandLine, devServerOrigin: string | undefined): void {
  commandLine.appendSwitch('host-resolver-rules', devServerOrigin === undefined ? 'MAP * ~NOTFOUND' : 'MAP * ~NOTFOUND, EXCLUDE localhost')
}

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
  // A file URL with a host names a network share.
  if (parsed.protocol === 'file:') return parsed.host === ''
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
  // A dead proxy is a second stop for every request, and it leaves WebRTC no
  // route that is not proxied. Chromium skips the proxy for loopback addresses
  // unless <-loopback> takes that exception away.
  await session.setProxy({
    proxyRules: 'http://127.0.0.1:1',
    proxyBypassRules: ['<-loopback>', ...(devServerOrigin === undefined ? [] : [new URL(devServerOrigin).host])].join(';')
  })
}

/** `appUrl` is undefined for the page of a local server: that page never leaves its first document. */
export function lockDownWebContents(contents: WebContents, appUrl: string | undefined): void {
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  // The window shows the app and nothing else. An artifact frame shows the
  // artifact that the app put in it: only the app starts a navigation there,
  // so a script or a link in an artifact cannot move its frame, also not to
  // the page of another artifact.
  contents.on('will-frame-navigate', (event) => {
    const allowed = event.isMainFrame
      ? event.url === appUrl
      : event.initiator === contents.mainFrame && event.url.startsWith(`${ARTIFACT_SCHEME}://`)
    if (!allowed) event.preventDefault()
  })
  contents.on('will-attach-webview', (event) => event.preventDefault())
}
