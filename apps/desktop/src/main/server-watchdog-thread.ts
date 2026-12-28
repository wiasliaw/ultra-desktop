import { parentPort, workerData } from 'node:worker_threads'
import { BEATS, CHECK_MS, GROWTH_LIMIT_MB, GROWTH_WINDOW_MS, STALL_LIMIT_MS, SWEEPS, type WatchdogMessage } from './server-watchdog-limits'

// Runs beside the main thread. A program that finds a way to flood the main
// process also delays each timer and each `destroy` there, so the end of the
// flood must come from here.
const shared = new Int32Array(workerData as SharedArrayBuffer)
const pids = new Set<number>()
parentPort!.on('message', ({ pid, runs }: WatchdogMessage) => (runs ? pids.add(pid) : pids.delete(pid)))

const memoryMb: number[] = []
let lastBeat = -1
let checksWithoutBeat = 0

setInterval(() => {
  const beat = Atomics.load(shared, BEATS)
  // Counts checks and not time, so the sleep of the machine is not a stall.
  checksWithoutBeat = beat === lastBeat ? checksWithoutBeat + 1 : 0
  lastBeat = beat
  memoryMb.push(process.memoryUsage.rss() / 1024 / 1024)
  if (memoryMb.length > GROWTH_WINDOW_MS / CHECK_MS) memoryMb.shift()

  const stalled = checksWithoutBeat * CHECK_MS >= STALL_LIMIT_MS
  const grew = memoryMb.at(-1)! - Math.min(...memoryMb) >= GROWTH_LIMIT_MB
  if (!stalled && !grew) return
  // Before the first signal, so the main thread knows the reason when it hears that a process is gone.
  Atomics.add(shared, SWEEPS, 1)
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // The process is already gone, and the main thread had no time to say so.
    }
  }
  pids.clear()
  // The main process can hold the memory for longer. That must not end a server that starts next.
  memoryMb.length = 0
}, CHECK_MS)
