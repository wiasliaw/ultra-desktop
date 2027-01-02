import { beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
const defaultSession = { name: 'app' }

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  clipboard: { writeText: vi.fn() },
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => handlers.set(channel, handler)
  },
  session: { defaultSession }
}))

const { registerIpc } = await import('./ipc')
const { IpcChannel } = await import('../shared/ultra-api')

type Spy = ReturnType<typeof vi.fn>

/** A service whose every method is a spy, so the test sees any call that got through. */
function spyService(): { service: never; calls: () => number; spy: (name: string) => Spy } {
  const spies = new Map<string | symbol, Spy>()
  const spy = (name: string | symbol) => {
    if (!spies.has(name)) spies.set(name, vi.fn(async () => []))
    return spies.get(name)!
  }
  const service = new Proxy({}, { get: (_target, name) => spy(name) }) as never
  return { service, spy, calls: () => [...spies.entries()].filter(([name]) => name !== 'onChange').reduce((sum, [, one]) => sum + one.mock.calls.length, 0) }
}

const mainFrame = { name: 'app' }
const fromApp = { senderFrame: mainFrame, sender: { mainFrame, session: defaultSession } }
const fromArtifact = { senderFrame: { name: 'artifact' }, sender: { mainFrame, session: defaultSession } }
const fromServerPage = { senderFrame: mainFrame, sender: { mainFrame, session: { name: 'server' } } }

let gateway: ReturnType<typeof spyService>
let sessions: ReturnType<typeof spyService>
let artifacts: ReturnType<typeof spyService>

beforeEach(() => {
  handlers.clear()
  gateway = spyService()
  sessions = spyService()
  artifacts = spyService()
  registerIpc({ gateway: gateway.service, sessions: sessions.service, artifacts: artifacts.service, env: {} })
})

const allCalls = () => gateway.calls() + sessions.calls() + artifacts.calls()

describe('registerIpc', () => {
  it('refuses every call that does not come from the top frame of the app window', async () => {
    const invokable = Object.values(IpcChannel).filter((channel) => handlers.has(channel))
    expect(invokable.length).toBeGreaterThan(20)
    expect(invokable).toContain(IpcChannel.artifactsCallTool)
    expect(invokable).toContain(IpcChannel.artifactsApprove)
    expect(invokable).toContain(IpcChannel.sessionsResolveApproval)

    for (const channel of invokable) {
      expect(() => handlers.get(channel)!(fromArtifact, 'a', 'b', 'c', {}), channel).toThrow('only available to the app window')
      // A frame that went away while the call travelled has no senderFrame.
      expect(() => handlers.get(channel)!({ senderFrame: null, sender: { mainFrame, session: defaultSession } }, 'a'), channel).toThrow()
      // The page of a local server is the top frame of its own window.
      expect(() => handlers.get(channel)!(fromServerPage, 'a', 'b', 'c', {}), channel).toThrow('only available to the app window')
    }
    expect(allCalls()).toBe(0)

    await handlers.get(IpcChannel.artifactsList)!(fromApp)
    expect(artifacts.calls()).toBe(1)
  })
})

// Each channel of the sessions: what the app window sends reaches the service as the strings and values that the
// service expects, and a call from any other frame reaches nothing.
const SESSION_CHANNELS: readonly { channel: string; args: unknown[]; method: string; expected: unknown[] }[] = [
  { channel: IpcChannel.sessionsList, args: [], method: 'list', expected: [] },
  { channel: IpcChannel.sessionsOpen, args: [7], method: 'open', expected: ['7'] },
  { channel: IpcChannel.sessionsOpenNew, args: [], method: 'openNew', expected: [] },
  { channel: IpcChannel.sessionsCreate, args: ['Hello'], method: 'create', expected: ['Hello'] },
  { channel: IpcChannel.sessionsSend, args: ['session-1', 'Hello'], method: 'send', expected: ['session-1', 'Hello'] },
  { channel: IpcChannel.sessionsStop, args: ['session-1'], method: 'stop', expected: ['session-1'] },
  { channel: IpcChannel.sessionsRestart, args: [7], method: 'restart', expected: ['7'] },
  { channel: IpcChannel.sessionsResolveApproval, args: ['session-1', 'call-1', 'allow-chat'], method: 'resolveApproval', expected: ['session-1', 'call-1', 'allow-chat'] },
  { channel: IpcChannel.sessionsRename, args: ['session-1', 'Inventory tool'], method: 'rename', expected: ['session-1', 'Inventory tool'] },
  { channel: IpcChannel.sessionsPin, args: ['session-1', true], method: 'setPinned', expected: ['session-1', true] },
  { channel: IpcChannel.sessionsArchive, args: ['session-1'], method: 'setArchived', expected: ['session-1', true] },
  { channel: IpcChannel.sessionsUnarchive, args: ['session-1'], method: 'setArchived', expected: ['session-1', false] },
  { channel: IpcChannel.sessionsDelete, args: ['session-1'], method: 'remove', expected: ['session-1'] },
  { channel: IpcChannel.sessionsSearch, args: ['THRESHOLD'], method: 'search', expected: ['THRESHOLD'] }
]

describe('the channels of the sessions', () => {
  it.each(SESSION_CHANNELS)(
    '$channel passes its arguments to the session service, and a call that does not come from the top frame of the app window reaches nothing',
    async ({ channel, args, method, expected }) => {
      const handler = handlers.get(channel)!
      expect(() => handler(fromArtifact, ...args)).toThrow('only available to the app window')
      expect(() => handler(fromServerPage, ...args)).toThrow('only available to the app window')
      expect(allCalls()).toBe(0)

      await handler(fromApp, ...args)
      expect(sessions.spy(method).mock.calls).toEqual([expected])
      expect(allCalls()).toBe(1)
    }
  )

  it('covers every channel of the sessions that the window can call', () => {
    const channels = Object.values(IpcChannel).filter((channel) => channel.startsWith('sessions:') && handlers.has(channel))
    expect(SESSION_CHANNELS.map((entry) => entry.channel).sort()).toEqual(channels.sort())
  })

  it('passes a pin only for true, and no approval with an unknown answer', async () => {
    await handlers.get(IpcChannel.sessionsPin)!(fromApp, 'session-1', 'yes')
    expect(sessions.spy('setPinned').mock.calls).toEqual([['session-1', false]])

    await handlers.get(IpcChannel.sessionsResolveApproval)!(fromApp, 'session-1', 'call-1', 'allow-always')
    expect(sessions.spy('resolveApproval').mock.calls).toEqual([])
  })
})
