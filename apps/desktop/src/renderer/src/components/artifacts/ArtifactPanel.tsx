import { CircleAlert, RotateCw, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { IconButton } from '@/components/shell/IconButton'
import type { OpenArtifact } from '@/hooks/use-artifacts'
import type { ArtifactView } from '../../../../shared/artifacts'
import { ArtifactApproval } from './ArtifactApproval'
import { ArtifactFrame } from './ArtifactFrame'

const MAX_ERROR_LENGTH = 300

export function ArtifactPanel({
  artifact,
  onApprove,
  onClose
}: {
  artifact: OpenArtifact
  onApprove: (view: ArtifactView) => void
  onClose: () => void
}) {
  const [reloadKey, setReloadKey] = useState(0)
  const [scriptError, setScriptError] = useState<string>()
  const view = artifact.state === 'ready' ? artifact.view : undefined
  const showFrame = view !== undefined && view.needsApproval.length === 0

  useEffect(() => setScriptError(undefined), [view?.src, reloadKey])
  // The text comes from the artifact, so it gets a fixed length.
  const onError = useCallback((message: string) => setScriptError(message.length > MAX_ERROR_LENGTH ? `${message.slice(0, MAX_ERROR_LENGTH)}…` : message), [])

  return (
    <aside aria-label="Artifact" className="flex w-[44%] max-w-[560px] min-w-[320px] shrink-0 flex-col border-l bg-background">
      <header className="app-drag flex h-12 shrink-0 items-center gap-1 border-b pr-2.5 pl-4">
        <h2 className="min-w-0 flex-1 truncate text-[13px] font-medium">{view?.title ?? 'Artifact'}</h2>
        {showFrame && (
          <IconButton label="Reload artifact" onClick={() => setReloadKey((key) => key + 1)}>
            <RotateCw />
          </IconButton>
        )}
        <IconButton label="Close artifact" onClick={onClose}>
          <X />
        </IconButton>
      </header>
      <div className="min-h-0 flex-1">
        {artifact.state === 'failed' && (
          <div role="alert" className="flex h-full flex-col items-center justify-center gap-2 px-8 text-center">
            <CircleAlert className="size-5 text-muted-foreground" />
            <p className="text-[13px] leading-5 text-muted-foreground">{artifact.message}</p>
          </div>
        )}
        {view && !showFrame && <ArtifactApproval view={view} onApprove={() => onApprove(view)} onClose={onClose} />}
        {view && showFrame && <ArtifactFrame view={view} reloadKey={reloadKey} onError={onError} />}
      </div>
      {scriptError !== undefined && showFrame && (
        <div role="alert" className="flex shrink-0 items-start gap-2 border-t py-2 pr-1.5 pl-4">
          <CircleAlert className="mt-1 size-3.5 shrink-0 text-destructive" />
          <p className="selectable min-w-0 flex-1 py-0.5 text-xs leading-5 [overflow-wrap:anywhere]">
            {scriptError === '' ? 'This artifact hit an error.' : `This artifact hit an error: ${scriptError}`}
          </p>
          <IconButton label="Dismiss error" onClick={() => setScriptError(undefined)}>
            <X />
          </IconButton>
        </div>
      )}
    </aside>
  )
}
