import { readFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface CannedRun {
  exitCode: number
  stdout: string
}

export interface FakeClaudeOutputs {
  version: CannedRun
  authStatus: CannedRun
}

export const samples: { version: CannedRun; authStatusLoggedIn: CannedRun; authStatusLoggedOut: CannedRun } = JSON.parse(
  readFileSync(new URL('./claude-code-samples.json', import.meta.url), 'utf8')
)

export const brokenClaude: FakeClaudeOutputs = {
  version: { exitCode: 1, stdout: '' },
  authStatus: { exitCode: 1, stdout: '' }
}

export async function writeFakeClaude(dir: string, outputs: FakeClaudeOutputs): Promise<void> {
  await writeFile(join(dir, 'version.out'), outputs.version.stdout)
  await writeFile(join(dir, 'auth-status.out'), outputs.authStatus.stdout)
  const script = `#!/bin/sh
printf '%s\\n' "$*" >> '${join(dir, 'calls.log')}'
case "$*" in
  '--version') /bin/cat '${join(dir, 'version.out')}'; exit ${outputs.version.exitCode} ;;
  'auth status --json') /bin/cat '${join(dir, 'auth-status.out')}'; exit ${outputs.authStatus.exitCode} ;;
esac
exit 64
`
  await writeFile(join(dir, 'claude'), script, { mode: 0o755 })
}

export async function readFakeClaudeCalls(dir: string): Promise<string[]> {
  return (await readFile(join(dir, 'calls.log'), 'utf8')).trimEnd().split('\n')
}
