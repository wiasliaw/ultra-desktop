import { useEffect, useState } from 'react'
import type { ClaudeStatus } from '../../shared/ultra-api'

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

export function App() {
  const [status, setStatus] = useState<ClaudeStatus>()
  const check = () => void window.ultra.checkClaudeStatus().then(setStatus)
  useEffect(check, [])

  if (status === undefined) return null
  if (status === 'ready') return <h1>Ultra Desktop</h1>

  const { message, command } = GUIDES[status]
  return (
    <main>
      <h1>Connect your AI account</h1>
      <p>{message}</p>
      <pre>
        <code>{command}</code>
      </pre>
      <button type="button" onClick={() => void window.ultra.copyText(command)}>
        Copy command
      </button>
      <button type="button" onClick={check}>
        Check again
      </button>
    </main>
  )
}
