import { describe, expect, it } from 'vitest'
import { ARTIFACT_CSP, ARTIFACT_IFRAME_SANDBOX, renderArtifactDocument } from './artifact-document'

describe('the artifact sandbox policy', () => {
  it('allows no network destination in any directive', () => {
    expect(ARTIFACT_CSP).not.toMatch(/https?:|wss?:|\*|'self'/)
    expect(ARTIFACT_CSP).toContain("default-src 'none'")
    expect(ARTIFACT_CSP).toContain("connect-src 'none'")
    expect(ARTIFACT_CSP).toContain("form-action 'none'")
    expect(ARTIFACT_CSP).toContain("frame-src 'none'")
  })

  it.each(['allow-same-origin', 'allow-top-navigation', 'allow-popups', 'allow-modals', 'allow-downloads'])('never grants %s', (flag) => {
    expect(ARTIFACT_IFRAME_SANDBOX).not.toContain(flag)
    expect(ARTIFACT_CSP).not.toContain(flag)
  })
})

describe('renderArtifactDocument', () => {
  it('puts the stored HTML in the body after the kit', () => {
    const document = renderArtifactDocument('<h1>Notes</h1>')
    expect(document.indexOf('window.ultra')).toBeGreaterThan(0)
    expect(document.indexOf('<h1>Notes</h1>')).toBeGreaterThan(document.indexOf('<body>'))
  })
})
