import { app } from 'electron'
import { CHECK_MS, type WatchdogMessage } from './server-watchdog-limits'
import startThread from './server-watchdog-thread?nodeWorker'

const MEMORY_LIMIT_MB = 512

export interface ServerWatchdog {
  /**
   * Watches the process of a server until the returned function runs. Calls `end` when the process holds too much
   * memory. Ends the process by its id when the main process is flooded, also while the main thread is blocked.
   */
  watch(pid: number, end: (reason: string) => void): () => void
}

export function createServerWatchdog(): ServerWatchdog {
  const watched = new Map<number, (reason: string) => void>()
  let tellThread: ((message: WatchdogMessage) => void) | undefined

  const start = () => {
    const shared = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)
    const beats = new Int32Array(shared)
    const thread = startThread({ workerData: shared })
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
      watched.set(pid, end)
      tell({ pid, runs: true })
      return () => {
        watched.delete(pid)
        tell({ pid, runs: false })
      }
    }
  }
}
