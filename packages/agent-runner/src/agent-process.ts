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
  terminateUnlessItExits(): Promise<void>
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
  child.stdout.on('error', () => {})
  child.stderr.on('error', () => {})

  const pid = child.pid as number
  let termination: Promise<void> | undefined
  const terminate = () => (termination ??= terminateGroup(pid))

  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', (text: string) => {
    stderr = lastBytes(redact(stderr + text), STDERR_LIMIT_BYTES)
  })

  const exited = new Promise<AgentExit>((resolve) => {
    const closed = new Promise((resolveClosed) => child.once('close', resolveClosed))
    child.once('exit', async (code, signal) => {
      await Promise.race([closed, terminate().then(() => sleep(SETTLE_MS))])
      child.stdout.destroy()
      child.stderr.destroy()
      resolve({ code, signal, stderr })
    })
  })

  const terminateUnlessItExits = async () => {
    await Promise.race([exited, sleep(SETTLE_MS, undefined, { ref: false })])
    await terminate()
  }
  child.stdin.on('error', terminateUnlessItExits)

  return { pid, stdin: child.stdin, stdout: child.stdout, exited, terminate, terminateUnlessItExits }
}
