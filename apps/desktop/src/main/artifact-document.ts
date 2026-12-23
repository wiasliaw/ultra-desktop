import themeCss from '../shared/theme.css?raw'
import kitCss from './artifact-kit/kit.css?raw'
import kitJs from './artifact-kit/kit.js?raw'

export const ARTIFACT_SCHEME = 'artifact'

// The document gets no network access and no way to load code or frames from
// anywhere else. Inline script and style are the only allowed sources: they
// come from the stored artifact, and the bridge is its one path to the host.
export const ARTIFACT_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'media-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "worker-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  'sandbox allow-scripts allow-forms'
].join('; ')

export const ARTIFACT_IFRAME_SANDBOX = 'allow-scripts allow-forms'

function inlineScript(source: string): string {
  return source.replaceAll('</script', '<\\/script')
}

export function renderArtifactDocument(html: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
${themeCss}
${kitCss}
</style>
<script>
${inlineScript(kitJs)}
</script>
</head>
<body>
${html}
</body>
</html>
`
}

export function artifactUrl(id: string, version: string): string {
  return `${ARTIFACT_SCHEME}://${id}/?v=${encodeURIComponent(version)}`
}
