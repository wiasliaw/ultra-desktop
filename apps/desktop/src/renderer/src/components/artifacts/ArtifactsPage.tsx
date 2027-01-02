import { AppWindow, Trash2, TriangleAlert, X } from 'lucide-react'
import { useState } from 'react'
import { IconButton } from '@/components/shell/IconButton'
import { Page, PageEmpty } from '@/components/shell/Page'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { ArtifactListEntry } from '../../../../shared/artifacts'

function ArtifactRow({
  entry,
  active,
  onOpen,
  onRemove
}: {
  entry: ArtifactListEntry
  active: boolean
  onOpen: () => void
  onRemove: () => void
}) {
  const [confirming, setConfirming] = useState(false)
  const title = entry.ok ? entry.title : 'Damaged artifact'

  if (confirming) {
    return (
      <li className="flex h-8 items-center gap-1 rounded-md bg-sidebar-accent pr-1 pl-2">
        <span className="min-w-0 flex-1 truncate text-[13px]">Delete {title}?</span>
        <Button size="sm" variant="destructive" className="h-6 px-2" onClick={onRemove}>
          Delete
        </Button>
        <IconButton label="Keep artifact" onClick={() => setConfirming(false)}>
          <X />
        </IconButton>
      </li>
    )
  }

  return (
    <li
      className={cn(
        'group flex h-8 items-center rounded-md pr-1 hover:bg-sidebar-accent focus-within:bg-sidebar-accent',
        active && 'bg-sidebar-accent'
      )}
    >
      {entry.ok ? (
        <button
          type="button"
          aria-current={active ? 'true' : undefined}
          onClick={onOpen}
          className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md pl-2 text-left text-[13px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
        >
          <AppWindow className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">{title}</span>
        </button>
      ) : (
        <span className="flex min-w-0 flex-1 items-center gap-2 pl-2 text-[13px] text-muted-foreground" title="The files of this artifact cannot be read.">
          <TriangleAlert className="size-3.5 shrink-0 text-warning" />
          <span className="truncate">{title}</span>
        </span>
      )}
      <span className="opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
        <IconButton label={`Delete ${title}`} side="right" onClick={() => setConfirming(true)}>
          <Trash2 />
        </IconButton>
      </span>
    </li>
  )
}

export function ArtifactsPage({
  entries,
  openId,
  onOpen,
  onRemove
}: {
  entries: readonly ArtifactListEntry[]
  openId: string | undefined
  onOpen: (id: string) => void
  onRemove: (id: string) => void
}) {
  return (
    <Page title="Artifacts" description="The tools that the agent built. Click one to open it.">
      <div className="mt-4 max-w-[300px]">
        {entries.length === 0 ? (
          <PageEmpty>Artifacts that the agent builds appear here.</PageEmpty>
        ) : (
          <ul aria-label="Artifacts" className="flex flex-col gap-px">
            {entries.map((entry) => (
              <ArtifactRow
                key={entry.id}
                entry={entry}
                active={entry.id === openId}
                onOpen={() => onOpen(entry.id)}
                onRemove={() => onRemove(entry.id)}
              />
            ))}
          </ul>
        )}
      </div>
    </Page>
  )
}
