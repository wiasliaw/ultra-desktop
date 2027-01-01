import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPace, type StoragePace } from './storage-pace'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

const work = (ms: number) => () => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Works for `workMs` again and again, for `ms` of time, and counts the turns. */
async function turnsIn(pace: StoragePace, workMs: number, ms: number): Promise<number> {
  const end = performance.now() + ms
  let turns = 0
  const loop = (async () => {
    for (;;) {
      await pace.untilCredit()
      if (performance.now() >= end) return
      await pace.spend(work(workMs))
      turns++
    }
  })()
  await vi.advanceTimersByTimeAsync(ms + 60_000)
  await loop
  return turns
}

it('slows a loop in the background after 10 seconds of work', async () => {
  const pace = createPace()

  expect(await turnsIn(pace, 5, 10_000)).toBe(2_000)
  // The loop has no credit left. It gets 1 percent of an hour: 36 seconds of work.
  const turns = await turnsIn(pace, 5, 3_600_000)
  expect(turns).toBeGreaterThan(7_000)
  expect(turns).toBeLessThan(7_400)
})

it('gives the credit back to a server that rests, and no more than that', async () => {
  const pace = createPace()
  await turnsIn(pace, 5, 11_000)

  await vi.advanceTimersByTimeAsync(24 * 3_600_000)

  const turns = await turnsIn(pace, 5, 20_000)
  expect(turns).toBeGreaterThan(2_000)
  expect(turns).toBeLessThan(2_100)
})

it('never slows the work of a call, and takes no credit for it', async () => {
  const pace = createPace()
  await turnsIn(pace, 5, 11_000)

  pace.setInCall(true)
  expect(await turnsIn(pace, 5, 30_000)).toBe(6_000)
  pace.setInCall(false)

  // The loop in the background has what it had before the call, and the share of the time since then.
  const turns = await turnsIn(pace, 5, 60_000)
  expect(turns).toBeGreaterThan(100)
  expect(turns).toBeLessThan(500)
})

it('lets the work that waits go on at once when a call begins', async () => {
  const pace = createPace()
  await pace.spend(async () => vi.advanceTimersByTimeAsync(20_000))
  let goesOn = false
  const waiting = pace.untilCredit().then(() => (goesOn = true))
  await vi.advanceTimersByTimeAsync(60_000)
  expect(goesOn).toBe(false)

  pace.setInCall(true)
  await waiting
  expect(vi.getTimerCount()).toBe(0)
})
