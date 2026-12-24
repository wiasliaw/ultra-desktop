import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { SCRIPTED_LAUNCH_ARGS } from '../acceptance/env'
import { expect, test } from './fixtures'

interface TimedCall {
  ms: number
  result: unknown
}
/** The calls of each server, by tool. */
type Calls = Record<string, Record<string, TimedCall[]>>
interface BackgroundRun {
  /** The milliseconds that the same ten timers took in an ordinary hidden page, and in a Worker of it. 15,000 is the end of the wait. */
  control10Timers: { page: number; worker: number }
  waitedMs: number
  window: { atStart: unknown; atEnd: unknown }
  before: Calls
  after: Calls
}

const waitMs = Number(process.env.BACKGROUND_WAIT_MS ?? 600_000)

test('a call returns within 1 second after the app was minimized and without focus', async ({ userDataDir, homeDir }) => {
  test.setTimeout(waitMs + 120_000)
  const electronPath = (await import('electron')).default as unknown as string
  const app = spawn(electronPath, ['-r', join(import.meta.dirname, 'harness', 'background-run.cjs'), '.', ...SCRIPTED_LAUNCH_ARGS], {
    env: { ...process.env, HOME: homeDir, ULTRA_USER_DATA_DIR: userDataDir, BACKGROUND_WAIT_MS: String(waitMs) },
    stdio: ['ignore', 'pipe', 'ignore']
  })
  let output = ''
  app.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()))
  await new Promise((resolve) => app.once('exit', resolve))

  const line = output.split('\n').find((candidate) => candidate.startsWith('RESULT '))
  expect(line, output).toBeDefined()
  const run = JSON.parse(line!.slice('RESULT '.length)) as BackgroundRun
  console.log(JSON.stringify(run, (key, value) => (Array.isArray(value) ? (value as TimedCall[]).map(({ ms }) => ms).join(' ') : value), 1))

  expect(run.window).toEqual({ atStart: { minimized: true, focused: false }, atEnd: { minimized: true, focused: false } })
  expect(run.waitedMs).toBeGreaterThanOrEqual(waitMs)
  for (const calls of [run.before, run.after]) {
    for (const server of ['plain', 'hidden-again']) {
      expect(calls[server]!.echo).toHaveLength(5)
      for (const { ms, result } of calls[server]!.echo) {
        expect(result).toEqual({ ok: true, value: 'hello' })
        expect(ms).toBeLessThan(1_000)
      }
      for (const { ms, result } of calls[server]!.ten_timers) {
        expect(result).toEqual({ ok: true, value: 'waited' })
        expect(ms, `ten timers of 10 ms in the server ${server}`).toBeLessThan(1_000)
      }
    }
  }
  const controlIsThrottled = run.control10Timers.page > 1_000
  // Without a throttled control the run proves nothing, so a run on CI must not skip.
  if (process.env.CI) expect(controlIsThrottled, 'The system throttled no hidden page.').toBe(true)
  test.skip(!controlIsThrottled, 'The system throttles no hidden page now, so this run cannot show that a server escapes it. A locked screen does this.')
})
