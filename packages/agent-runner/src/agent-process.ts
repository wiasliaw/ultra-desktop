import { spawn } from 'node:child_process'
import { once } from 'node:events'
import type { Readable, Writable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'

export interface AgentExit {
  readonly code: number | null
  readonly signal: NodeJS.Signals | null
  readonly stderr: string
}

export interface AgentProcess {
  readonly pid: number
  readonly stdin: Writable
  readonly stdout: Readable
  readonly exited: Promise<AgentExit>
  terminate(): Promise<void>
  exitsSoon(): Promise<boolean>
}

const STDERR_LIMIT_BYTES = 4096
const KILL_AFTER_MS = 2_000
const POLL_MS = 20
const SETTLE_MS = 500

function lastBytes(text: string, limit: number): string {
  return Buffer.from(text).subarray(-limit).toString()
}

function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    return process.kill(-pid, signal)
  } catch {
    return false
  }
}

async function terminateGroup(pid: number): Promise<void> {
  const deadline = Date.now() + KILL_AFTER_MS
  signalGroup(pid, 'SIGTERM')
  while (signalGroup(pid, 0)) {
    if (Date.now() >= deadline) {
      signalGroup(pid, 'SIGKILL')
      return
    }
    await sleep(POLL_MS)
  }
}

export async function startAgentProcess(options: {
  readonly command: string
  readonly args: readonly string[]
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  readonly redact: (text: string) => string
}): Promise<AgentProcess> {
  const { command, args, cwd, env, redact } = options
  const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true })
  child.on('error', () => {})
  await once(child, 'spawn')
  for (const stream of [child.stdin, child.stdout, child.stderr]) {
    stream.on('error', () => {})
  }

  const pid = child.pid as number
  let termination: Promise<void> | undefined
  const terminate = () => (termination ??= terminateGroup(pid))

  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', (text: string) => {
    stderr = lastBytes(redact(stderr + text), STDERR_LIMIT_BYTES)
  })

  const closed = new Promise((resolve) => child.once('close', resolve))
  const exit = new Promise<Pick<AgentExit, 'code' | 'signal'>>((resolve) =>
    child.once('exit', (code, signal) => resolve({ code, signal }))
  )
  const exited = exit.then(async (status) => {
    await Promise.race([closed, terminate().then(() => sleep(SETTLE_MS, undefined, { ref: false }))])
    child.stdout.destroy()
    child.stderr.destroy()
    return { ...status, stderr }
  })

  const exitsSoon = () => Promise.race([exit.then(() => true), sleep(SETTLE_MS, false, { ref: false })])

  return { pid, stdin: child.stdin, stdout: child.stdout, exited, terminate, exitsSoon }
}
