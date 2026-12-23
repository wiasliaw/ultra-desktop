import { PanelLeft } from 'lucide-react'
import type { ReactNode } from 'react'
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
  return (
    <TooltipProvider>
      <div className="flex h-full">
        <Sidebar collapsed={collapsed} onCollapse={() => setCollapsed(true)}>
          {sidebar}
        </Sidebar>
        <main className="flex min-w-[420px] flex-1 flex-col">
          <header
            className={cn(
              'app-drag flex h-12 shrink-0 items-center gap-2 pr-3 transition-[padding] duration-200 ease-out motion-reduce:transition-none',
              collapsed ? 'pl-[84px]' : 'pl-4'
            )}
          >
            {collapsed && (
              <IconButton label="Show sidebar" onClick={() => setCollapsed(false)}>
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
