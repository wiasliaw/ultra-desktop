import { TIME_LIMIT_SECONDS } from './server-limits'

// A program that changes its storage in a loop between two calls would keep the
// disk busy for as long as the app runs, and nobody would see it. So a server
// has credit for as much of this work as one call can do, and gets a small
// share of the time back: enough for two small changes each second.
//
// Work during a call is free and never waits. The time limit of the call ends
// it, and a call that waited here would fail at that limit for no reason that
// the user can see.
const CREDIT_MS = TIME_LIMIT_SECONDS * 1000
const SHARE_OF_THE_TIME = 0.01

export interface StoragePace {
  /** Tells whether a call or a start runs. The work that waits goes on at once. */
  setInCall(inCall: boolean): void
  /** Resolves when the server has credit, or when a call runs. */
  untilCredit(): Promise<void>
  /** Runs one piece of work on the disk and takes its time from the credit. */
  spend<T>(work: () => Promise<T>): Promise<T>
}

/** One for each server, not for each page: a program that starts again gets no new credit. */
export function createPace(): StoragePace {
  let credit = CREDIT_MS
  let last = performance.now()
  let inCall = false
  const waiting = new Set<() => void>()

  return {
    setInCall(value) {
      inCall = value
      if (inCall) for (const goOn of waiting) goOn()
    },

    async untilCredit() {
      const now = performance.now()
      credit = Math.min(CREDIT_MS, credit + (now - last) * SHARE_OF_THE_TIME)
      last = now
      if (credit >= 0 || inCall) return
      await new Promise<void>((resolve) => {
        const goOn = () => {
          clearTimeout(timer)
          waiting.delete(goOn)
          resolve()
        }
        const timer = setTimeout(goOn, -credit / SHARE_OF_THE_TIME)
        waiting.add(goOn)
      })
    },

    async spend(work) {
      const free = inCall
      const began = performance.now()
      const result = await work()
      if (!free) credit -= performance.now() - began
      return result
    }
  }
}
