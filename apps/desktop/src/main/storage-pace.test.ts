import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPace } from './storage-pace'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

/** Works for `workMs` again and again, for `ms` of time, and counts the turns. */
async function turnsIn(pace: (spentMs: number) => Promise<void>, workMs: number, ms: number): Promise<number> {
  const end = performance.now() + ms
  let turns = 0
  let ended = false
  const loop = (async () => {
    while (!ended) {
      await new Promise((resolve) => setTimeout(resolve, workMs))
      if (performance.now() > end) return
      turns++
      await pace(workMs)
    }
  })()
  await vi.advanceTimersByTimeAsync(ms)
  ended = true
  await vi.advanceTimersByTimeAsync(60_000)
  await loop
  return turns
}

it('lets one call use the whole time for changes, and slows a loop that goes on', async () => {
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
