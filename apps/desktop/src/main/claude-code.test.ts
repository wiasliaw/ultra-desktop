import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFakeClaudeCalls, samples, writeFakeClaude, type CannedRun } from '../../fixtures/fake-claude'
import { checkClaudeStatus, claudeStatus, runClaude, type CommandResult } from './claude-code'

const ran = ({ exitCode, stdout }: CannedRun): CommandResult => ({ kind: 'ran', exitCode, stdout })
const notFound: CommandResult = { kind: 'not-found' }

describe('claudeStatus', () => {
  it('is ready when auth status reports a signed-in account', () => {
    expect(claudeStatus({ version: ran(samples.version), authStatus: ran(samples.authStatusLoggedIn) })).toBe('ready')
  })

  it('is logged-out when auth status reports no account', () => {
    expect(claudeStatus({ version: ran(samples.version), authStatus: ran(samples.authStatusLoggedOut) })).toBe('logged-out')
  })

  it('is not-installed when the claude command does not exist', () => {
    expect(claudeStatus({ version: notFound, authStatus: notFound })).toBe('not-installed')
  })

  it('is not-installed when claude --version fails', () => {
    const version = ran({ exitCode: 1, stdout: '' })
    expect(claudeStatus({ version, authStatus: ran(samples.authStatusLoggedIn) })).toBe('not-installed')
  })

  it('is logged-out when auth status prints no JSON', () => {
    const authStatus = ran({ exitCode: 0, stdout: 'Logged in.\n' })
    expect(claudeStatus({ version: ran(samples.version), authStatus })).toBe('logged-out')
  })
})

describe('checkClaudeStatus', () => {
  let home: string

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'claude-code-test-'))
  })

  afterEach(async () => {
    await rm(home, { recursive: true, force: true })
  })

  it('finds claude in ~/.local/bin when PATH has only the system directories', async () => {
    const binDir = join(home, '.local', 'bin')
    await mkdir(binDir, { recursive: true })
    await writeFakeClaude(binDir, { version: samples.version, authStatus: samples.authStatusLoggedIn })

    expect(await checkClaudeStatus({ HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' })).toBe('ready')
    expect(await readFakeClaudeCalls(binDir)).toEqual(['--version', 'auth status --json'])
  })

  it('runClaude reports not-found when no claude is on PATH', async () => {
    expect(await runClaude(['--version'], { PATH: home })).toEqual({ kind: 'not-found' })
  })

  it('runClaude keeps the output of a command that exits with an error', async () => {
    await writeFakeClaude(home, { version: samples.version, authStatus: samples.authStatusLoggedOut })

    expect(await runClaude(['auth', 'status', '--json'], { PATH: home })).toEqual(ran(samples.authStatusLoggedOut))
  })
})
