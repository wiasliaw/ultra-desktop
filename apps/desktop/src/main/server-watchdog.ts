import { app } from 'electron'
import { MEMORY_LIMIT_MB } from './server-limits'
import { BEATS, CHECK_MS, SWEEPS, type WatchdogMessage } from './server-watchdog-limits'
import startThread from './server-watchdog-thread?nodeWorker'

export interface Watch {
  stop(): void
  /** Whether the watchdog ended the process because the main process was flooded. Each server ends then, also one that did nothing. */
  endedForAll(): boolean
}

export interface ServerWatchdog {
  /**
   * Watches the process of a server until `stop`. Calls `end` when the process holds too much memory. Ends the process
   * by its id when the main process is flooded, also while the main thread is blocked.
   */
  watch(pid: number, end: (reason: string) => void): Watch
}

export function createServerWatchdog(): ServerWatchdog {
  const watched = new Map<number, (reason: string) => void>()
  const shared = new Int32Array(new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT))
  let tellThread: ((message: WatchdogMessage) => void) | undefined

  const start = () => {
    const thread = startThread({ workerData: shared.buffer })
    setInterval(() => {
      Atomics.add(shared, BEATS, 1)
      if (watched.size === 0) return
      for (const { pid, memory } of app.getAppMetrics()) {
        if (memory.workingSetSize > MEMORY_LIMIT_MB * 1024) watched.get(pid)?.(`The server used more than ${MEMORY_LIMIT_MB} MB of memory.`)
      }
    }, CHECK_MS)
    return (message: WatchdogMessage) => thread.postMessage(message)
  }

  return {
    watch(pid, end) {
      // A signal to process 0 goes to the app itself.
      if (pid <= 0) throw new Error('The page of the server has no process.')
      const tell = (tellThread ??= start())
      const sweeps = Atomics.load(shared, SWEEPS)
      watched.set(pid, end)
      tell({ pid, runs: true })
      return {
        stop() {
          watched.delete(pid)
          tell({ pid, runs: false })
        },
        endedForAll: () => Atomics.load(shared, SWEEPS) !== sweeps
      }
    }
  }
}
