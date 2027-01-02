import type { ReactNode } from 'react'

/** A page of the middle column: a heading, a line that says what the page holds, and its content. */
export function Page({ title, description, action, children }: { title: string; description?: string; action?: ReactNode; children?: ReactNode }) {
  return (
    <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[880px] px-8 pt-2 pb-10">
        <div className="flex items-center gap-2">
          <h2 className="min-w-0 flex-1 text-xl font-semibold tracking-[-0.01em]">{title}</h2>
          {action}
        </div>
        {description && <p className="mt-1 text-[13px] leading-5 text-muted-foreground">{description}</p>}
        {children}
      </div>
    </div>
  )
}

export function PageEmpty({ children }: { children: ReactNode }) {
  return <p className="px-2 py-1 text-[13px] leading-5 text-muted-foreground/80">{children}</p>
}
