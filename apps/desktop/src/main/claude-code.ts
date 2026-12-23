import { execFile } from 'node:child_process'
import { delimiter, join } from 'node:path'
import type { ClaudeStatus } from '../shared/ultra-api'

export type CommandResult = { kind: 'not-found' } | { kind: 'ran'; exitCode: number | null; stdout: string }

const TIMEOUT_MS = 15_000

export function claudeStatus({ version, authStatus }: { version: CommandResult; authStatus: CommandResult }): ClaudeStatus {
  if (version.kind === 'not-found' || version.exitCode !== 0) return 'not-installed'
  if (authStatus.kind === 'ran' && reportsLoggedIn(authStatus.stdout)) return 'ready'
  return 'logged-out'
}

function reportsLoggedIn(stdout: string): boolean {
  try {
    const status: unknown = JSON.parse(stdout)
    return typeof status === 'object' && status !== null && 'loggedIn' in status && status.loggedIn === true
  } catch {
    return false
  }
}

export async function checkClaudeStatus(env: NodeJS.ProcessEnv): Promise<ClaudeStatus> {
  const claudeEnv = { ...env, PATH: claudeSearchPath(env) }
  const version = await runClaude(['--version'], claudeEnv)
  const authStatus = await runClaude(['auth', 'status', '--json'], claudeEnv)
  return claudeStatus({ version, authStatus })
}

export function claudeSearchPath({ PATH, HOME }: NodeJS.ProcessEnv): string {
  return [PATH, HOME && join(HOME, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(delimiter)
}

export function runClaude(args: string[], env: NodeJS.ProcessEnv): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile('claude', args, { env, timeout: TIMEOUT_MS }, (error, stdout) => {
      if (!error) resolve({ kind: 'ran', exitCode: 0, stdout })
      else if (error.code === 'ENOENT') resolve({ kind: 'not-found' })
      else resolve({ kind: 'ran', exitCode: typeof error.code === 'number' ? error.code : null, stdout })
    })
  })
}
