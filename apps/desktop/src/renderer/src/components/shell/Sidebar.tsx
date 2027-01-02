import { PanelLeft } from 'lucide-react'
import type { MouseEvent, ReactNode, Ref } from 'react'
import { IconButton } from './IconButton'

export function Sidebar({
  onCollapse,
  collapseButtonRef,
  children
}: {
  onCollapse: (event: MouseEvent) => void
  collapseButtonRef: Ref<HTMLButtonElement>
  children: ReactNode
}) {
  return (
    <aside aria-label="Sidebar" className="flex h-full flex-col overflow-hidden bg-sidebar">
      <div className="app-drag flex h-12 shrink-0 items-center justify-end px-2.5">
        <IconButton ref={collapseButtonRef} label="Hide sidebar" onClick={onCollapse}>
          <PanelLeft />
        </IconButton>
      </div>
      {children}
    </aside>
  )
}
