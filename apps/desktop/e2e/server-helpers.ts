import type { ElectronApplication } from '@playwright/test'

type Entry = typeof import('../src/main/index')

/**
 * Drives the server runtime of the real app from its main process. The runtime
 * is an export of the built entry file. The file runs already, so `require`
 * returns the module that the app uses.
 */
export const serversOf = (app: ElectronApplication) => ({
  start: (id: string, code: string) =>
    app.evaluate(
      async ({ app }, input) => {
        await app.whenReady()
        const load = process.getBuiltinModule('node:module').createRequire(`${app.getAppPath()}/`)
        return (load('./out/main/index.js') as Entry).servers.start(input.id, input.code)
      },
      { id, code }
    ),
  call: (id: string, tool: string, args: Record<string, unknown> = {}) =>
    app.evaluate(
      ({ app }, input) => {
        const load = process.getBuiltinModule('node:module').createRequire(`${app.getAppPath()}/`)
        return (load('./out/main/index.js') as Entry).servers.call(input.id, input.tool, input.args)
      },
      { id, tool, args }
    )
})

/** The hidden windows of the servers, as the main process sees them. */
export const serverWindows = (app: ElectronApplication) =>
  app.evaluate(({ app, BrowserWindow, session }) =>
    BrowserWindow.getAllWindows()
      .filter((window) => window.webContents.session !== session.defaultSession)
      .map((window) => {
        const pid = window.webContents.getOSProcessId()
        return {
          pid,
          visible: window.isVisible(),
          sandboxed: app.getAppMetrics().find((metric) => metric.pid === pid)?.sandboxed
        }
      })
  )

export const processRuns = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** A server that counts in memory and has one tool of each kind that the tests need. */
export const COUNTER_SERVER = `
let count = 0
ultra.addTool('add', ({ by }) => { count += by; return { count } })
ultra.addTool('fail', () => { throw new Error('The counter is broken.') })
ultra.addTool('return_page', () => window)
ultra.addTool('loop', () => { for (;;); })
ultra.addTool('close_page', () => { window.close() })
`
