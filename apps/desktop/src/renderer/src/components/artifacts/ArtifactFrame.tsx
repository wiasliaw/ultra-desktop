import { useEffect, useRef } from 'react'
import type { ArtifactView } from '../../../../shared/artifacts'

interface CallToolMessage {
  readonly ultraArtifact: true
  readonly type: 'call-tool'
  readonly requestId: number
  readonly connector: string
  readonly tool: string
  readonly args: unknown
}

interface ErrorMessage {
  readonly ultraArtifact: true
  readonly type: 'error'
  readonly message: string
}

function isArtifactMessage(data: unknown): data is CallToolMessage | ErrorMessage {
  return typeof data === 'object' && data !== null && (data as { ultraArtifact?: unknown }).ultraArtifact === true
}

// The frame has no API of its own. This component is its only link to the
// app: it forwards tool calls for this artifact id and nothing else. The main
// process decides whether the artifact can make the call.
export function ArtifactFrame({ view, reloadKey, onError }: { view: ArtifactView; reloadKey: number; onError: (message: string) => void }) {
  const frame = useRef<HTMLIFrameElement>(null)

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const target = frame.current?.contentWindow
      if (!target || event.source !== target || !isArtifactMessage(event.data)) return
      const message = event.data
      if (message.type === 'error') {
        onError(String(message.message))
        return
      }
      if (message.type !== 'call-tool') return
      void window.ultra.artifacts
        .callTool(view.id, String(message.connector), String(message.tool), message.args)
        .catch(() => ({ ok: false, message: 'The app could not make the call.' }))
        .then((result) => target.postMessage({ ultraHost: true, type: 'tool-result', requestId: message.requestId, ...result }, '*'))
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [view.id, onError])

  return (
    <iframe
      ref={frame}
      key={`${view.src}#${reloadKey}`}
      title={view.title}
      src={view.src}
      sandbox={view.sandbox}
      referrerPolicy="no-referrer"
      className="h-full w-full border-0"
    />
  )
}
