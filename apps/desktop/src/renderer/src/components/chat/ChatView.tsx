import { AppWindow, CircleAlert, RotateCw } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import type { ApprovalDecision, ChatItem, ChatState } from '../../../../shared/chat'
import { Composer } from './Composer'
import { Markdown } from './Markdown'
import { ToolCall } from './ToolCall'

const STICK_THRESHOLD = 48

function Item({
  item,
  onResolve,
  onRestart,
  onOpenArtifact
}: {
  item: ChatItem
  onResolve: (callId: string, decision: ApprovalDecision) => void
  onRestart: () => void
  onOpenArtifact: (id: string) => void
}) {
  switch (item.kind) {
    case 'user':
      return (
        <div className="flex justify-end pt-3">
          <div className="selectable max-w-[85%] rounded-2xl bg-secondary px-4 py-2.5 text-[0.9375rem] leading-6 whitespace-pre-wrap [overflow-wrap:anywhere]">
            {item.text}
          </div>
        </div>
      )
    case 'assistant':
      return <Markdown text={item.text} />
    case 'tool':
      return <ToolCall item={item} onResolve={onResolve} />
    case 'artifact':
      return (
        <div className="flex items-center gap-3 rounded-xl border bg-card py-2.5 pr-2.5 pl-3.5 shadow-xs">
          <AppWindow className="size-4 shrink-0 text-muted-foreground" />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[13px] font-medium">{item.title}</span>
            <span className="text-xs text-muted-foreground">{item.action === 'created' ? 'Artifact created' : 'Artifact updated'}</span>
          </div>
          <Button size="sm" variant="outline" onClick={() => onOpenArtifact(item.artifactId)}>
            Open
          </Button>
        </div>
      )
    case 'error':
      return (
        <div role="alert" className="flex flex-col items-start gap-2.5 rounded-xl border border-destructive/30 bg-destructive/5 p-3.5">
          <div className="flex gap-2 text-[13px] leading-5">
            <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
            <p className="selectable">{item.message}</p>
          </div>
          <Button size="sm" variant="outline" onClick={onRestart}>
            <RotateCw />
            Restart conversation
          </Button>
        </div>
      )
  }
}

export function ChatView({ chat, empty, onOpenArtifact }: { chat: ChatState; empty: ReactNode; onOpenArtifact: (id: string) => void }) {
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const busy = chat.status === 'starting' || chat.status === 'running'

  useLayoutEffect(() => {
    const element = scroller.current
    if (element && stick.current) element.scrollTop = element.scrollHeight
  }, [chat.items, chat.thinking, chat.status])

  useEffect(() => {
    if (chat.items.at(-1)?.kind === 'user') stick.current = true
  }, [chat.items])

  const onScroll = () => {
    const element = scroller.current
    if (element) stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < STICK_THRESHOLD
  }

  const reset = () => void window.ultra.chat.reset()
  const resolve = (callId: string, decision: ApprovalDecision) => void window.ultra.chat.resolveApproval(callId, decision)

  return (
    <>
      {chat.items.length === 0 ? (
        empty
      ) : (
        <div ref={scroller} onScroll={onScroll} className="scroll-thin min-h-0 flex-1 overflow-y-auto">
          <div role="log" aria-label="Conversation" className="mx-auto flex w-full max-w-[46rem] flex-col gap-4 px-6 pt-2 pb-8">
            {chat.items.map((item) => (
              <Item key={item.id} item={item} onResolve={resolve} onRestart={reset} onOpenArtifact={onOpenArtifact} />
            ))}
            {busy && (chat.thinking || chat.status === 'starting' || chat.items.at(-1)?.kind === 'user') && (
              <p role="status" className="flex items-center gap-2 text-[13px] text-muted-foreground">
                <span className="size-1.5 animate-pulse rounded-full bg-muted-foreground/70" />
                {chat.status === 'starting' ? 'Starting the agent' : 'Thinking'}
              </p>
            )}
          </div>
        </div>
      )}
      <div className="mx-auto w-full max-w-[46rem] shrink-0 px-6 pb-5">
        {chat.connectorsChanged && (
          <div className="mb-2 flex items-center justify-between gap-3 rounded-lg border bg-muted/50 py-1.5 pr-1.5 pl-3 text-[13px] text-muted-foreground">
            <span>Your connectors changed. Start a new chat to use them.</span>
            <Button size="sm" variant="outline" onClick={reset}>
              New chat
            </Button>
          </div>
        )}
        <Composer
          busy={busy}
          disabled={chat.status === 'failed'}
          onSend={(text) => void window.ultra.chat.send(text)}
          onStop={() => void window.ultra.chat.stop()}
        />
      </div>
    </>
  )
}
