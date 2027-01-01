import { app } from 'electron'
import { MEMORY_LIMIT_MB } from './server-limits'
import { CHECK_MS, type WatchdogMessage } from './server-watchdog-limits'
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

const sharedNumber = () => new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))

export function createServerWatchdog(): ServerWatchdog {
  const watched = new Map<number, (reason: string) => void>()
  const beats = sharedNumber()
  let tellThread: ((message: WatchdogMessage) => void) | undefined

  const start = () => {
    const thread = startThread({ workerData: beats.buffer })
    setInterval(() => {
      Atomics.add(beats, 0, 1)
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
      const ended = sharedNumber()
      watched.set(pid, end)
      tell({ pid, runs: true, ended: ended.buffer })
      return {
        stop() {
          watched.delete(pid)
          tell({ pid, runs: false })
        },
        endedForAll: () => Atomics.load(ended, 0) === 1
      }
    }
  }
}
