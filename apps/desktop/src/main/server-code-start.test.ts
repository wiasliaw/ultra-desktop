import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const spawn = vi.fn()
vi.mock('node:child_process', () => ({ spawn }))

const { codeProblem } = await import('./server-code')

describe('codeProblem, when the parser process cannot start', () => {
  beforeEach(() => {
    spawn.mockReset()
  })

  it.each<[string, () => unknown]>([
    [
      'the system reports the error later',
      () => {
        // What Node.js gives when the system has no file handle left: a process without pipes, then an error event.
        const child = new EventEmitter()
        process.nextTick(() => child.emit('error', Object.assign(new Error('spawn EMFILE'), { code: 'EMFILE' })))
        return child
      }
    ],
    [
      'the start throws',
      () => {
        throw Object.assign(new Error('spawn EMFILE'), { code: 'EMFILE' })
      }
    ]
  ])('tells the agent to call again when %s, and the next check starts a parser again', async (_, start) => {
    spawn.mockImplementation(start)

    expect(await codeProblem('1')).toBe('code: the app could not start the check of the code. Call the tool again.')
    expect(await codeProblem('1')).toBe('code: the app could not start the check of the code. Call the tool again.')
    expect(spawn).toHaveBeenCalledTimes(2)
  })
})
