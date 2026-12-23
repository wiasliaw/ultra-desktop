import { PanelLeft } from 'lucide-react'
import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react'
import { TooltipProvider } from '@/components/ui/tooltip'
import { usePersistentState } from '@/hooks/use-persistent-state'
import { cn } from '@/lib/utils'
import { IconButton } from './IconButton'
import { Sidebar } from './Sidebar'

export function AppShell({
  sidebar,
  title,
  headerActions,
  panel,
  children
}: {
  sidebar: ReactNode
  title?: string
  headerActions?: ReactNode
  panel?: ReactNode
  children: ReactNode
}) {
  const [collapsed, setCollapsed] = usePersistentState('shell.sidebar-collapsed', false)
  const showButton = useRef<HTMLButtonElement>(null)
  const hideButton = useRef<HTMLButtonElement>(null)
  const toggled = useRef(false)

  // The button that the user pressed leaves the page. After a key press,
  // focus moves to the button that undoes the action. After a mouse click it
  // stays put: moving it would pop that button's tooltip under the pointer.
  useEffect(() => {
    if (!toggled.current) return
    toggled.current = false
    ;(collapsed ? showButton : hideButton).current?.focus()
  }, [collapsed])

  const toggle = (next: boolean, event: MouseEvent) => {
    toggled.current = event.detail === 0
    setCollapsed(next)
  }
  return (
    <TooltipProvider>
      <div className="flex h-full">
        <Sidebar collapsed={collapsed} onCollapse={(event) => toggle(true, event)} collapseButtonRef={hideButton}>
          {sidebar}
        </Sidebar>
        <main className="flex min-w-[340px] flex-1 flex-col">
          <header
            className={cn(
              'app-drag flex h-12 shrink-0 items-center gap-2 pr-3 transition-[padding] duration-200 ease-out motion-reduce:transition-none',
              collapsed ? 'pl-[84px]' : 'pl-4'
            )}
          >
            {collapsed && (
              <IconButton ref={showButton} label="Show sidebar" onClick={(event) => toggle(false, event)}>
                <PanelLeft />
              </IconButton>
            )}
            <h1 className="min-w-0 flex-1 truncate text-[13px] font-medium">{title}</h1>
            {headerActions}
          </header>
          <div className="flex min-h-0 flex-1 flex-col">{children}</div>
        </main>
        {panel}
      </div>
    </TooltipProvider>
  )
}
