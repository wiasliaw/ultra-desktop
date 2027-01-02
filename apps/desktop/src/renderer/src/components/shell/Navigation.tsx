import { LayoutGrid, Plug, SlidersHorizontal, SquarePen, type LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** What the middle column shows. */
export type View = 'session' | 'artifacts' | 'connectors' | 'settings'
export type PageView = Exclude<View, 'session'>

export const PAGES: Record<PageView, { readonly label: string; readonly icon: LucideIcon }> = {
  artifacts: { label: 'Artifacts', icon: LayoutGrid },
  connectors: { label: 'Connectors', icon: Plug },
  settings: { label: 'Settings', icon: SlidersHorizontal }
}

const ITEM = 'flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] outline-none hover:bg-sidebar-accent focus-visible:ring-[3px] focus-visible:ring-ring/40'

function NavItem({ icon: Icon, current, onClick, children }: { icon: LucideIcon; current?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-current={current ? 'page' : undefined} onClick={onClick} className={cn(ITEM, current && 'bg-sidebar-accent')}>
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      {children}
    </button>
  )
}

function PageItem({ page, view, onNavigate }: { page: PageView; view: View; onNavigate: (view: View) => void }) {
  return (
    <NavItem icon={PAGES[page].icon} current={view === page} onClick={() => onNavigate(page)}>
      {PAGES[page].label}
    </NavItem>
  )
}

export interface SessionRow {
  readonly title: string
}

export function Navigation({
  view,
  sessions,
  onNavigate,
  onNewSession
}: {
  view: View
  sessions: readonly SessionRow[]
  onNavigate: (view: View) => void
  onNewSession: () => void
}) {
  return (
    <>
      <nav aria-label="Views" className="flex shrink-0 flex-col gap-px px-2.5">
        <NavItem icon={SquarePen} onClick={onNewSession}>
          New session
        </NavItem>
        <PageItem page="artifacts" view={view} onNavigate={onNavigate} />
        <PageItem page="connectors" view={view} onNavigate={onNavigate} />
      </nav>
      <section aria-labelledby="sidebar-sessions" className="flex min-h-0 flex-1 flex-col">
        <div className="mt-4 flex h-7 shrink-0 items-center pr-3 pl-[18px]">
          <h2 id="sidebar-sessions" className="text-xs font-medium text-muted-foreground">
            Sessions
          </h2>
        </div>
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2.5 pb-2">
          {sessions.length === 0 ? (
            <p className="px-2 py-1 text-[13px] leading-5 text-muted-foreground/80">Sessions that you start appear here.</p>
          ) : (
            <ul aria-label="Sessions" className="flex flex-col gap-px">
              {sessions.map((session, index) => (
                <li key={index}>
                  <button
                    type="button"
                    aria-current={view === 'session' ? 'page' : undefined}
                    onClick={() => onNavigate('session')}
                    className={cn(ITEM, 'min-h-8 py-1 pr-1', view === 'session' && 'bg-sidebar-accent')}
                  >
                    <span className="min-w-0 flex-1 truncate">{session.title}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
      <div className="shrink-0 border-t px-2.5 pt-2 pb-2.5">
        <PageItem page="settings" view={view} onNavigate={onNavigate} />
      </div>
    </>
  )
}
