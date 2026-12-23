import { Check, Copy, RotateCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { ClaudeStatus } from '../../../../shared/ultra-api'

const INSTALL_COMMAND = 'curl -fsSL https://claude.ai/install.sh | bash'

const GUIDES: Record<Exclude<ClaudeStatus, 'ready'>, { message: string; command: string }> = {
  'not-installed': {
    message: 'Ultra Desktop runs Claude Code. Install it in your terminal first:',
    command: INSTALL_COMMAND
  },
  'logged-out': {
    message: 'Claude Code is installed. Run this command in your terminal to sign in with your Claude account:',
    command: 'claude auth login'
  }
}

export function ClaudeGuide({ status, onCheckAgain }: { status: Exclude<ClaudeStatus, 'ready'>; onCheckAgain: () => void }) {
  const { message, command } = GUIDES[status]
  const [copied, setCopied] = useState(false)
  useEffect(() => setCopied(false), [command])
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])

  const copy = () => void window.ultra.copyText(command).then(() => setCopied(true))

  return (
    <div className="flex flex-1 items-center justify-center px-6 pb-16">
      <section aria-labelledby="claude-guide-title" className="flex w-full max-w-md flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <p className="text-xs font-medium text-muted-foreground">Step {status === 'not-installed' ? '1' : '2'} of 2</p>
          <h2 id="claude-guide-title" className="text-xl font-semibold tracking-tight">
            Connect your AI account
          </h2>
          <p className="text-sm leading-6 text-muted-foreground">{message}</p>
        </div>
        <pre className="selectable overflow-x-auto rounded-lg border bg-muted/60 px-3.5 py-3 font-mono text-[13px] leading-5">
          <code>{command}</code>
        </pre>
        <div className="flex gap-2">
          <Button type="button" onClick={copy}>
            {copied ? <Check /> : <Copy />}
            Copy command
          </Button>
          <Button type="button" variant="outline" onClick={onCheckAgain}>
            <RotateCw />
            Check again
          </Button>
          <span role="status" className="sr-only">
            {copied ? 'Copied to the clipboard' : ''}
          </span>
        </div>
      </section>
    </div>
  )
}
