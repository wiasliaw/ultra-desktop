import { PanelLeft } from 'lucide-react'
import type { MouseEvent, ReactNode, Ref } from 'react'
import { cn } from '@/lib/utils'
import { IconButton } from './IconButton'

export const SIDEBAR_WIDTH = 272

export function Sidebar({
  collapsed,
  onCollapse,
  collapseButtonRef,
  children
}: {
  collapsed: boolean
  onCollapse: (event: MouseEvent) => void
  collapseButtonRef: Ref<HTMLButtonElement>
  children: ReactNode
}) {
  return (
    <aside
      aria-label="Sidebar"
      aria-hidden={collapsed}
      inert={collapsed}
      style={{ width: collapsed ? 0 : SIDEBAR_WIDTH }}
      className={cn(
        'shrink-0 overflow-hidden bg-sidebar transition-[width] duration-200 ease-out motion-reduce:transition-none',
        !collapsed && 'border-r'
      )}
    >
      <div style={{ width: SIDEBAR_WIDTH }} className="flex h-full flex-col">
        <div className="app-drag flex h-12 shrink-0 items-center justify-end px-2.5">
          <IconButton ref={collapseButtonRef} label="Hide sidebar" onClick={onCollapse}>
            <PanelLeft />
          </IconButton>
        </div>
        <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-2.5 pb-4">{children}</div>
      </div>
    </aside>
  )
}

export function SidebarSection({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  const id = `sidebar-${title.toLowerCase().replace(/\s+/g, '-')}`
  return (
    <section aria-labelledby={id} className="flex flex-col gap-0.5">
      <div className="flex h-7 items-center justify-between pr-0.5 pl-2">
        <h2 id={id} className="text-xs font-medium text-muted-foreground">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  )
}

export function SidebarEmpty({ children }: { children: ReactNode }) {
  return <p className="px-2 py-1 text-[13px] leading-5 text-muted-foreground/80">{children}</p>
}
