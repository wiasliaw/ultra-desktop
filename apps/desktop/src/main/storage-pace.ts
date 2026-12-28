import { TIME_LIMIT_SECONDS } from './server-limits'

// A program that changes its storage in a loop between two calls would keep the
// disk busy for as long as the app runs, and nobody would see it. So a server
// has credit for as much work on the disk as one call can do, and gets a small
// share of the time back: enough for one small change every half second.
const CREDIT_MS = TIME_LIMIT_SECONDS * 1000
const SHARE_OF_THE_TIME = 0.01

/** Call the function after each piece of work. It waits while the server has no credit. */
export function createPace(): (spentMs: number) => Promise<void> {
  let credit = CREDIT_MS
  let last = performance.now()
  return async (spentMs) => {
    const now = performance.now()
    credit = Math.min(CREDIT_MS, credit + (now - last) * SHARE_OF_THE_TIME) - spentMs
    last = now
    if (credit < 0) await new Promise((resolve) => setTimeout(resolve, -credit / SHARE_OF_THE_TIME))
  }
}
