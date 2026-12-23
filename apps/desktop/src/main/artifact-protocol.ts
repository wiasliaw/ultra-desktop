import { protocol, type Session } from 'electron'
import { ARTIFACT_CSP, ARTIFACT_SCHEME, renderArtifactDocument } from './artifact-document'
import { readArtifact, type ArtifactId, type ArtifactStore } from './artifact-store'

export function registerArtifactScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: ARTIFACT_SCHEME, privileges: { standard: true, secure: true } }])
}

export function serveArtifacts(session: Session, store: ArtifactStore): void {
  session.protocol.handle(ARTIFACT_SCHEME, async (request) => {
    const url = new URL(request.url)
    if (request.method !== 'GET' || url.pathname !== '/') return new Response(null, { status: 404 })
    const artifact = await readArtifact(store, url.hostname as ArtifactId)
    if (!artifact.ok || !('html' in artifact.value)) return new Response(null, { status: 404 })
    return new Response(renderArtifactDocument(artifact.value.html), {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': ARTIFACT_CSP,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff'
      }
    })
  })
}
