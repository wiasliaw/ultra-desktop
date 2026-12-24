import { describe, expect, it, vi } from 'vitest'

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

/** A service whose every method is a spy, so the test sees any call that got through. */
function spyService(): { service: never; calls: () => number } {
  const spies = new Map<string | symbol, ReturnType<typeof vi.fn>>()
  const service = new Proxy(
    {},
    {
      get: (_target, name) => {
        if (!spies.has(name)) spies.set(name, vi.fn(async () => []))
        return spies.get(name)
      }
    }
  ) as never
  return { service, calls: () => [...spies.entries()].filter(([name]) => name !== 'onChange').reduce((sum, [, spy]) => sum + spy.mock.calls.length, 0) }
}

describe('registerIpc', () => {
  it('refuses every call that does not come from the top frame of the app window', async () => {
    const gateway = spyService()
    const chat = spyService()
    const artifacts = spyService()
    registerIpc({ gateway: gateway.service, chat: chat.service, artifacts: artifacts.service, env: {} })

    const invokable = Object.values(IpcChannel).filter((channel) => handlers.has(channel))
    expect(invokable.length).toBeGreaterThan(10)
    expect(invokable).toContain(IpcChannel.artifactsCallTool)
    expect(invokable).toContain(IpcChannel.artifactsApprove)

    const mainFrame = { name: 'app' }
    const artifactFrame = { name: 'artifact' }
    for (const channel of invokable) {
      const fromFrame = { senderFrame: artifactFrame, sender: { mainFrame, session: defaultSession } }
      expect(() => handlers.get(channel)!(fromFrame, 'a', 'b', 'c', {}), channel).toThrow('only available to the app window')
      // A frame that went away while the call travelled has no senderFrame.
      expect(() => handlers.get(channel)!({ senderFrame: null, sender: { mainFrame, session: defaultSession } }, 'a'), channel).toThrow()
      // The page of a local server is the top frame of its own window.
      const fromServer = { senderFrame: mainFrame, sender: { mainFrame, session: { name: 'server' } } }
      expect(() => handlers.get(channel)!(fromServer, 'a', 'b', 'c', {}), channel).toThrow('only available to the app window')
    }
    expect(gateway.calls() + chat.calls() + artifacts.calls()).toBe(0)

    await handlers.get(IpcChannel.artifactsList)!({ senderFrame: mainFrame, sender: { mainFrame, session: defaultSession } })
    expect(artifacts.calls()).toBe(1)
  })
})
