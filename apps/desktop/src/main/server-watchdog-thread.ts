import { parentPort, workerData } from 'node:worker_threads'
import { CHECK_MS, GROWTH_LIMIT_MB, GROWTH_WINDOW_MS, STALL_LIMIT_MS, type WatchdogMessage } from './server-watchdog-limits'

// Runs beside the main thread. A program that finds a way to flood the main
// process also delays each timer and each `destroy` there, so the end of the
// flood must come from here.
const beats = new Int32Array(workerData as SharedArrayBuffer)
const watched = new Map<number, Int32Array>()
parentPort!.on('message', (message: WatchdogMessage) => {
  if (message.runs) watched.set(message.pid, new Int32Array(message.ended))
  else watched.delete(message.pid)
})

const memoryMb: number[] = []
let lastBeat = -1
let checksWithoutBeat = 0

setInterval(() => {
  const beat = Atomics.load(beats, 0)
  // Counts checks and not time, so the sleep of the machine is not a stall.
  checksWithoutBeat = beat === lastBeat ? checksWithoutBeat + 1 : 0
  lastBeat = beat
  memoryMb.push(process.memoryUsage.rss() / 1024 / 1024)
  if (memoryMb.length > GROWTH_WINDOW_MS / CHECK_MS) memoryMb.shift()

  const stalled = checksWithoutBeat * CHECK_MS >= STALL_LIMIT_MS
  const grew = memoryMb.at(-1)! - Math.min(...memoryMb) >= GROWTH_LIMIT_MB
  if (!stalled && !grew) return
  for (const [pid, ended] of watched) {
    // Before the signal, so the main thread knows the reason when it hears that the process is gone.
    Atomics.store(ended, 0, 1)
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // The process is already gone, and the main thread had no time to say so.
    }
  }
  watched.clear()
  // The main process can hold the memory for longer. That must not end a server that starts next.
  memoryMb.length = 0
}, CHECK_MS)
