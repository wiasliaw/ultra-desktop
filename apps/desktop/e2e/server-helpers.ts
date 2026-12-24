import type { ElectronApplication } from '@playwright/test'
import { execFileSync, spawnSync } from 'node:child_process'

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

/** Runs a script in the page of the only server. The program itself runs in a Worker and cannot reach the page. */
export const inServerPage = (app: ElectronApplication, script: string): Promise<unknown> =>
  app.evaluate(
    ({ BrowserWindow, session }, code) =>
      BrowserWindow.getAllWindows()
        .find((window) => window.webContents.session !== session.defaultSession)!
        .webContents.executeJavaScript(code) as Promise<unknown>,
    script
  )

/** Ends the app when its processes hold more than 2 GB, and after 60 seconds, so a broken protection does not take the memory of the machine. */
export function limitAppMemory(app: ElectronApplication): void {
  const main = app.process()
  const began = Date.now()
  const timer = setInterval(() => {
    const processes = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8' }).trim().split('\n')
    const ofApp = processes.map((line) => line.trim().split(/\s+/).map(Number)).filter(([pid, parent]) => pid === main.pid || parent === main.pid)
    const mb = ofApp.reduce((sum, [, , kb]) => sum + kb! / 1024, 0)
    if (mb > 2048 || Date.now() - began > 60_000) main.kill('SIGKILL')
  }, 200)
  main.once('exit', () => clearInterval(timer))
}

/** A process that was killed stays in the list as a zombie (state Z) until its parent, the main process, has time for it. */
export const processRuns = (pid: number): boolean => {
  const { stdout } = spawnSync('/bin/ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' })
  return stdout.trim() !== '' && !stdout.startsWith('Z')
}

/** A server that counts in memory and has one tool of each kind that the tests need. */
export const COUNTER_SERVER = `
let count = 0
ultra.addTool('add', ({ by }) => { count += by; return { count } })
ultra.addTool('fail', () => { throw new Error('The counter is broken.') })
ultra.addTool('fail_long', () => { throw new Error('x'.repeat(1_000_000)) })
ultra.addTool('throw_bare', () => { throw Object.create(null) })
ultra.addTool('throw_odd', () => { throw Object.assign(new Error(), { message: { odd: true } }) })
ultra.addTool('return_circle', () => { const circle = {}; circle.circle = circle; return circle })
ultra.addTool('return_text', ({ length }) => 'x'.repeat(length))
ultra.addTool('loop', () => { for (;;); })
ultra.addTool('work', ({ ms }) => { const end = Date.now() + ms; while (Date.now() < end); return 'worked' })
`
