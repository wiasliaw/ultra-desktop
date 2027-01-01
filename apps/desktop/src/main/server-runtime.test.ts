import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerRuntime } from './server-runtime'
import type { ServerStorage, StorageAnswer } from './server-storage'

// The order of the work on the storage, with a window that runs no page. The
// real window is too fast and too slow by chance: a test in the app sees a
// wrong order only sometimes. The e2e tests run the real one.

function deferred<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => (resolve = done))
  return { promise, resolve }
}

const { windows, FakeWindow } = vi.hoisted(() => {
  const windows: InstanceType<typeof FakeWindow>[] = []
  class FakeWindow {
    /** The answers that each question of the main process for the next step brought. */
    readonly questions: StorageAnswer[][] = []
    /** Gives the next step to the main process. */
    send: (step: unknown) => void = () => undefined
    /** Ends the tool that runs. */
    finish: () => void = () => undefined
    die: () => void = () => undefined
    readonly webContents = {
      once: (_event: string, listener: () => void) => (this.die = listener),
      getOSProcessId: () => 1,
      executeJavaScript: (script: string): Promise<unknown> => {
        const answers = /^nextStorageStep\((.*)\)$/s.exec(script)?.[1]
        if (answers !== undefined) {
          this.questions.push(JSON.parse(answers) as StorageAnswer[])
          return new Promise((resolve) => (this.send = resolve))
        }
        if (script.startsWith('call(')) return new Promise((resolve) => (this.finish = () => resolve({ ok: true, json: '1' })))
        return Promise.resolve({ ok: true, json: 'null' })
      }
    }
    constructor() {
      windows.push(this)
    }
    loadURL = () => Promise.resolve()
    destroy = () => undefined
  }
  return { windows, FakeWindow }
})

vi.mock('electron', () => ({ BrowserWindow: FakeWindow, session: { fromPartition: () => ({ protocol: { handle: () => undefined, unhandle: () => undefined } }) } }))
vi.mock('./network-lockdown', () => ({ lockDownSession: () => Promise.resolve(), lockDownWebContents: () => undefined }))
vi.mock('./server-page?script', () => ({ default: '' }))
vi.mock('./server-watchdog', () => ({ createServerWatchdog: () => ({ watch: () => ({ stop: () => undefined, endedForAll: () => false }) }) }))

const { createServerRuntime } = await import('./server-runtime')

const step = [{ request: 1, op: 'set', key: 'a', json: '1' }]
const stored: StorageAnswer[] = [{ request: 1, ok: true }]
/** Lets everything run that waits for no timer and for no promise of the test. */
const settle = () => vi.advanceTimersByTimeAsync(0)

let runtime: ServerRuntime
let json: ReturnType<typeof vi.fn<ServerStorage['json']>>
let change: ReturnType<typeof vi.fn<ServerStorage['change']>>

beforeEach(async () => {
  vi.useFakeTimers()
  windows.length = 0
  json = vi.fn(async () => '{}')
  change = vi.fn(async () => stored)
  runtime = createServerRuntime()
  await runtime.start({ id: 'notes', code: '', tools: [], storage: { json, change }, onStatus: () => undefined })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('the last change of a page', () => {
  it.each(['now', 'after-the-call'] as const)('is over when a stop (%s) is over, so nothing writes to the storage after that', async (when) => {
    const write = deferred<StorageAnswer[]>()
    change.mockReturnValueOnce(write.promise)
    windows[0]!.send(step)
    await settle()
    expect(change).toHaveBeenCalledWith(step)
    let stopped = false

    const stop = runtime.stop('notes', 'An update.', when).then(() => (stopped = true))
    await settle()
    expect(stopped).toBe(false)

    write.resolve(stored)
    await stop
    expect(change).toHaveBeenCalledTimes(1)
  })

  it('is over before the next page reads the storage', async () => {
    const write = deferred<StorageAnswer[]>()
    change.mockReturnValueOnce(write.promise)
    windows[0]!.send(step)
    await settle()
    windows[0]!.die()

    const called = runtime.call('notes', 'add', '{}')
    await settle()
    expect(windows).toHaveLength(2)
    expect(json).toHaveBeenCalledTimes(1)

    write.resolve(stored)
    await settle()
    expect(json).toHaveBeenCalledTimes(2)
    windows[1]!.finish()
    expect(await called).toEqual({ ok: true, json: '1' })
  })
})

describe('the pace of the changes', () => {
  /** One change between two calls takes more time than the whole credit. */
  async function useTheCredit(): Promise<void> {
    change.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 11_000))
      return stored
    })
    windows[0]!.send(step)
    await vi.advanceTimersByTimeAsync(11_000)
  }

  it('gives the answers to the page at once, and holds only the next change', async () => {
    await useTheCredit()
    expect(windows[0]!.questions).toEqual([[], stored])

    windows[0]!.send(step)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(change).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(change).toHaveBeenCalledTimes(2)
  })

  it('gives no new credit to a program that starts again', async () => {
    await useTheCredit()
    windows[0]!.die()
    const called = runtime.call('notes', 'add', '{}')
    await settle()
    windows[1]!.finish()
    await called

    windows[1]!.send(step)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(change).toHaveBeenCalledTimes(1)
  })

  it('does not hold a change while a call runs, also not one that waited before the call', async () => {
    await useTheCredit()
    windows[0]!.send(step)
    await settle()
    expect(change).toHaveBeenCalledTimes(1)

    const called = runtime.call('notes', 'add', '{}')
    await settle()
    expect(change).toHaveBeenCalledTimes(2)
    for (let i = 0; i < 100; i++) {
      windows[0]!.send(step)
      await settle()
    }
    expect(change).toHaveBeenCalledTimes(102)

    windows[0]!.finish()
    await called
    windows[0]!.send(step)
    await settle()
    expect(change).toHaveBeenCalledTimes(102)
  })
})
