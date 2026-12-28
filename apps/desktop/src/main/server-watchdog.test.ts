import { describe, expect, it, vi } from 'vitest'

const toThread = vi.fn()

vi.mock('electron', () => ({ app: { getAppMetrics: () => [] } }))
vi.mock('./server-watchdog-thread?nodeWorker', () => ({ default: () => ({ postMessage: toThread }) }))

const { createServerWatchdog } = await import('./server-watchdog')

describe('createServerWatchdog', () => {
  it('tells the thread when a process ends, so the thread sends no signal to a process id that the system gave to another program', () => {
    vi.useFakeTimers()
    const watch = createServerWatchdog().watch(4321, () => undefined)
    expect(toThread.mock.calls).toEqual([[{ pid: 4321, runs: true }]])

    watch.stop()
    expect(toThread.mock.calls.at(-1)).toEqual([{ pid: 4321, runs: false }])
  })

  it('refuses process 0, because a signal to it goes to the app itself', () => {
    expect(() => createServerWatchdog().watch(0, () => undefined)).toThrow('The page of the server has no process.')
  })
})
