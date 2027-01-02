import { Ban, Check, CircleAlert, LoaderCircle, ShieldQuestion } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { ApprovalDecision, ChatItem, ToolStatus } from '../../../../shared/chat'

type ToolItem = Extract<ChatItem, { kind: 'tool' }>

const STATUS: Record<ToolStatus, { label: string; icon: typeof Check; className: string }> = {
  'awaiting-approval': { label: 'Needs your approval', icon: ShieldQuestion, className: 'text-warning' },
  running: { label: 'Running', icon: LoaderCircle, className: 'animate-spin text-muted-foreground' },
  succeeded: { label: 'Succeeded', icon: Check, className: 'text-success' },
  failed: { label: 'Failed', icon: CircleAlert, className: 'text-destructive' },
  denied: { label: 'Denied', icon: Ban, className: 'text-muted-foreground' }
}

function ToolName({ item }: { item: ToolItem }) {
  return (
    <span className="min-w-0 truncate">
      <span className="font-medium">{item.serverName}</span>
      <span className="mx-1.5 text-muted-foreground/60">·</span>
      <span className="font-mono text-[12.5px]">{item.tool}</span>
    </span>
  )
}

export function ToolCall({ item, onResolve }: { item: ToolItem; onResolve: (callId: string, decision: ApprovalDecision) => void }) {
  const status = STATUS[item.status]
  const Icon = status.icon

  if (item.status === 'awaiting-approval') {
    const args = JSON.stringify(item.args, null, 2)
    return (
      <section aria-label={`Approve ${item.tool} on ${item.serverName}`} className="rounded-xl border bg-card shadow-xs">
        <div className="flex items-center gap-2 px-3.5 pt-3 text-[13px]">
          <Icon className={cn('size-4 shrink-0', status.className)} />
          <ToolName item={item} />
        </div>
        <p className="px-3.5 pt-1.5 text-[13px] leading-5 text-muted-foreground">
          The agent wants to call a tool that can change data in {item.serverName}.
        </p>
        {args !== '{}' && (
          <pre className="selectable scroll-thin mx-3.5 mt-2.5 max-h-40 overflow-auto rounded-md bg-muted/70 px-2.5 py-2 font-mono text-xs leading-5">
            {args}
          </pre>
        )}
        <div className="flex flex-wrap gap-2 p-3.5 pt-3">
          <Button size="sm" onClick={() => onResolve(item.id, 'allow-once')}>
            Allow once
          </Button>
          <Button size="sm" variant="outline" onClick={() => onResolve(item.id, 'allow-chat')}>
            Allow for this session
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onResolve(item.id, 'deny')}>
            Deny
          </Button>
        </div>
      </section>
    )
  }

  return (
    <div
      data-status={item.status}
      data-tool-row
      aria-label={`${item.tool} on ${item.serverName}: ${status.label}`}
      role="group"
      className="flex items-center gap-2 text-[13px] text-muted-foreground"
    >
      <Icon className={cn('size-3.5 shrink-0', status.className)} />
      <span className="flex min-w-0 text-foreground/85">
        <ToolName item={item} />
      </span>
      <span className="shrink-0 text-xs">{item.message ?? status.label}</span>
    </div>
  )
}
