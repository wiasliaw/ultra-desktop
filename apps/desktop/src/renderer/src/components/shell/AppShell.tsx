import { PanelLeft } from 'lucide-react'
import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react'
import { usePanelRef, type LayoutChangedMeta } from 'react-resizable-panels'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { TooltipProvider } from '@/components/ui/tooltip'
import { usePersistentState } from '@/hooks/use-persistent-state'
import { cn } from '@/lib/utils'
import { IconButton } from './IconButton'
import { Sidebar } from './Sidebar'

// Widths in px. A border between two columns is 1 px wide.
const LEFT = { min: 200, max: 400, initial: 272 }
const RIGHT = { min: 320, initial: 460 }
const MIDDLE_MIN = 340
const BORDER = 1

/** Stores the width of a column after the user resized it. Other changes (window size, first layout) keep the stored width. */
function useStoredWidth(key: string, initial: number) {
  const [width, setWidth] = usePersistentState(key, initial)
  const panel = usePanelRef()
  // A key press on a border reports the layout before React writes the new
  // width to the DOM, and the size in pixels comes from the DOM.
  const onLayoutChanged = (_layout: unknown, meta: LayoutChangedMeta) => {
    if (!meta.isUserInteraction) return
    requestAnimationFrame(() => {
      const size = panel.current?.getSize().inPixels
      if (size !== undefined) setWidth(Math.round(size))
    })
  }
  return { width, panel, onLayoutChanged }
}

// The left column sits in the outer group and the right column in an inner
// group with the middle column. A drag of one border therefore never resizes
// the column on the far side. When the window narrows, the inner group gives
// up space first: the middle column down to its minimum, then the right
// column. Only when the inner group is at its minimum does the left column
// shrink.
export function AppShell({
  sidebar,
  title,
  headerActions,
  panel,
  panelHidden = false,
  children
}: {
  sidebar: ReactNode
  title?: string
  headerActions?: ReactNode
  /** The right column. While hidden, it stays mounted and keeps its width. */
  panel?: ReactNode
  panelHidden?: boolean
  children: ReactNode
}) {
  const [collapsed, setCollapsed] = usePersistentState('shell.sidebar-collapsed', false)
  const left = useStoredWidth('shell.left-width', LEFT.initial)
  const right = useStoredWidth('shell.right-width', RIGHT.initial)
  const showButton = useRef<HTMLButtonElement>(null)
  const hideButton = useRef<HTMLButtonElement>(null)
  const toggled = useRef(false)
  const panelShown = Boolean(panel) && !panelHidden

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
      <ResizablePanelGroup id="columns" onLayoutChanged={left.onLayoutChanged}>
        {!collapsed && (
          <>
            <ResizablePanel
              id="left"
              panelRef={left.panel}
              defaultSize={left.width}
              minSize={LEFT.min}
              maxSize={LEFT.max}
              groupResizeBehavior="preserve-pixel-size"
            >
              <Sidebar onCollapse={(event) => toggle(true, event)} collapseButtonRef={hideButton}>
                {sidebar}
              </Sidebar>
            </ResizablePanel>
            <ResizableHandle aria-label="Resize sidebar" className="app-no-drag" />
          </>
        )}
        <ResizablePanel id="content" minSize={panelShown ? MIDDLE_MIN + BORDER + RIGHT.min : MIDDLE_MIN}>
          <ResizablePanelGroup id="content-columns" onLayoutChanged={right.onLayoutChanged}>
            <ResizablePanel id="middle" minSize={MIDDLE_MIN} data-fill={panel && panelHidden ? '' : undefined}>
              <main className="flex h-full flex-col">
                <header
                  className={cn('app-drag flex h-12 shrink-0 items-center gap-2 pr-3', collapsed ? 'pl-[84px]' : 'pl-4')}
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
            </ResizablePanel>
            {panel && (
              <>
                <ResizableHandle aria-label="Resize panel" className="app-no-drag" hidden={panelHidden} />
                <ResizablePanel
                  id="right"
                  panelRef={right.panel}
                  defaultSize={right.width}
                  minSize={RIGHT.min}
                  groupResizeBehavior="preserve-pixel-size"
                  hidden={panelHidden}
                >
                  {panel}
                </ResizablePanel>
              </>
            )}
          </ResizablePanelGroup>
        </ResizablePanel>
      </ResizablePanelGroup>
    </TooltipProvider>
  )
}
