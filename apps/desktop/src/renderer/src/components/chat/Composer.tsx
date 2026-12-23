import { ArrowUp, Square } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Button } from '@/components/ui/button'

const MAX_HEIGHT = 208

export function Composer({ busy, disabled, onSend, onStop }: { busy: boolean; disabled: boolean; onSend: (text: string) => void; onStop: () => void }) {
  const [text, setText] = useState('')
  const ref = useRef<HTMLTextAreaElement>(null)
  const canSend = !busy && !disabled && text.trim() !== ''

  useEffect(() => {
    const element = ref.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT)}px`
  }, [text])

  useEffect(() => {
    if (!busy && !disabled) ref.current?.focus()
  }, [busy, disabled])

  const send = () => {
    if (!canSend) return
    onSend(text.trim())
    setText('')
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    send()
  }

  return (
    <form
      aria-label="Message"
      onSubmit={(event) => {
        event.preventDefault()
        send()
      }}
      className="flex items-end gap-2 rounded-2xl border border-input bg-card py-2 pr-2 pl-4 shadow-sm transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/25"
    >
      <textarea
        ref={ref}
        rows={1}
        value={text}
        disabled={disabled}
        placeholder="Ask the agent to build something"
        aria-label="Message to the agent"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        className="selectable scroll-thin min-h-8 flex-1 resize-none bg-transparent py-1.5 text-[0.9375rem] leading-5 outline-none placeholder:text-muted-foreground/70 disabled:opacity-50"
      />
      {busy ? (
        <Button type="button" size="icon" aria-label="Stop" onClick={onStop} className="rounded-full">
          <Square className="size-3 fill-current" />
        </Button>
      ) : (
        <Button type="submit" size="icon" aria-label="Send" disabled={!canSend} className="rounded-full">
          <ArrowUp />
        </Button>
      )}
    </form>
  )
}
