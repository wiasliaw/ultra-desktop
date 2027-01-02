import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCoalescedWriter } from './coalesced-writer'

const INTERVAL_MS = 200
const WRITE_MS = 5

let writes: { value: number; startedAt: number }[]
let running: number
let mostAtOnce: number
let errors: unknown[]
let failNext: boolean

function writer(writeMs = WRITE_MS) {
  return createCoalescedWriter<number>(
    async (value) => {
      writes.push({ value, startedAt: Date.now() })
      running += 1
      mostAtOnce = Math.max(mostAtOnce, running)
      await new Promise((resolve) => setTimeout(resolve, writeMs))
      running -= 1
      if (failNext) {
        failNext = false
        throw new Error('disk full')
      }
    },
    { intervalMs: INTERVAL_MS, onError: (error) => errors.push(error) }
  )
}

beforeEach(() => {
  vi.useFakeTimers()
  writes = []
  running = 0
  mostAtOnce = 0
  errors = []
  failNext = false
})

afterEach(() => vi.useRealTimers())

describe('a coalesced writer', () => {
  it('writes a stream of 2,000 values in about one write per interval, and the disk ends with the last value', async () => {
    const stream = writer()
    // 2,000 chunks in 10 s, the stress pace of the prototype: 10 chunks in each 50 ms.
    for (let value = 1; value <= 2_000; value += 1) {
      stream.schedule(value)
      if (value % 10 === 0) await vi.advanceTimersByTimeAsync(50)
    }
    const flushed = stream.flush()
    await vi.advanceTimersByTimeAsync(2 * WRITE_MS)
    await flushed

    expect(writes.at(-1)?.value).toBe(2_000)
    expect(writes.length).toBeGreaterThanOrEqual(45)
    expect(writes.length).toBeLessThanOrEqual(55)
    const gaps = writes.slice(1).map((write, index) => write.startedAt - writes[index]!.startedAt)
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(INTERVAL_MS)
    expect(mostAtOnce).toBe(1)
  })

  it('starts the next write only after the running one ends, when a write takes longer than the interval', async () => {
    const slow = writer(500)
    slow.schedule(1)
    await vi.advanceTimersByTimeAsync(0)
    slow.schedule(2)
    slow.schedule(3)
    await vi.advanceTimersByTimeAsync(499)
    expect(writes.map((write) => write.value)).toEqual([1])
    await vi.advanceTimersByTimeAsync(10)
    expect(writes.map((write) => write.value)).toEqual([1, 3])
    expect(mostAtOnce).toBe(1)
  })

  it('flushes at once, without the wait of the interval, and resolves when the disk holds the last value', async () => {
    const stream = writer()
    stream.schedule(1)
    await vi.advanceTimersByTimeAsync(0)
    stream.schedule(2)
    const flushed = stream.flush()
    let done = false
    void flushed.then(() => (done = true))

    await vi.advanceTimersByTimeAsync(2 * WRITE_MS)
    expect(done).toBe(true)
    expect(writes.map((write) => write.value)).toEqual([1, 2])
    expect(writes[1]!.startedAt - writes[0]!.startedAt).toBeLessThan(INTERVAL_MS)
  })

  it('reports a failed write and still writes the next value', async () => {
    const stream = writer()
    failNext = true
    stream.schedule(1)
    await vi.advanceTimersByTimeAsync(WRITE_MS)
    expect(errors).toMatchObject([{ message: 'disk full' }])

    stream.schedule(2)
    await vi.advanceTimersByTimeAsync(INTERVAL_MS)
    expect(writes.map((write) => write.value)).toEqual([1, 2])
    await expect(stream.flush()).resolves.toBeUndefined()
  })

  it('writes nothing when nothing changed', async () => {
    const stream = writer()
    await stream.flush()
    await vi.advanceTimersByTimeAsync(INTERVAL_MS * 5)
    expect(writes).toEqual([])
  })
})
