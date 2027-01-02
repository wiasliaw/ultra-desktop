import type { ElectronApplication, Page } from '@playwright/test'
import { execFile, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { LocalServerEvent } from '../src/shared/local-servers'

type Entry = typeof import('../src/main/index')
export type LocalServers = Entry['localServers']

/**
 * Calls one function of the server service in the real app. The service is an
 * export of the built entry file. The file runs already, so `require` returns
 * the module that the app uses.
 */
export const inService = <Name extends Exclude<keyof LocalServers, 'hostTools'>>(
  app: ElectronApplication,
  name: Name,
  ...args: Parameters<LocalServers[Name]>
): Promise<Awaited<ReturnType<LocalServers[Name]>>> =>
  app.evaluate(
    ({ app }, input) => {
      const load = process.getBuiltinModule('node:module').createRequire(`${app.getAppPath()}/`)
      const { localServers } = load('./out/main/index.js') as Entry
      return (localServers[input.name as 'read'] as (...args: unknown[]) => unknown)(...input.args)
    },
    { name, args }
  ) as Promise<Awaited<ReturnType<LocalServers[Name]>>>

/** Calls a tool of the agent, for example `server_create`, and returns its text. */
export const agentTool = (app: ElectronApplication, name: string, args: Record<string, unknown>): Promise<{ failed: boolean; text: string }> =>
  app.evaluate(
    async ({ app }, input) => {
      const load = process.getBuiltinModule('node:module').createRequire(`${app.getAppPath()}/`)
      const { localServers } = load('./out/main/index.js') as Entry
      const { isError, content } = await localServers.hostTools.find((tool) => tool.name === input.name)!.handler(input.args)
      return { failed: isError === true, text: (content[0] as { text: string }).text }
    },
    { name, args }
  )

/** The tools that a program adds with a plain name, each one with a schema that accepts every object. */
export const toolsIn = (code: string) =>
  [...code.matchAll(/ultra\.addTool\('([^']+)'/g)].map(([, name]) => ({ name: name!, description: 'A test tool.', inputSchema: { type: 'object' } as Record<string, unknown>, readOnly: false }))

export async function createServer(app: ElectronApplication, name: string, code: string, tools = toolsIn(code)): Promise<string> {
  const { failed, text } = await agentTool(app, 'server_create', { name, description: 'A test server.', tools, code })
  if (failed) throw new Error(text)
  return (JSON.parse(text) as { id: string }).id
}

/**
 * Puts code into the files of a stored server that `server_create` refuses, for example with an `import()`. The refusal
 * is a help for the agent and not a protection, so the tests of the protections go around it. Approve the server after it.
 */
export async function storeCode(userDataDir: string, id: string, code: string): Promise<void> {
  const folder = join(userDataDir, 'servers', id)
  const manifest = JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8')) as Record<string, unknown>
  const codeHash = createHash('sha256').update(code).digest('hex')
  await writeFile(join(folder, `code-${codeHash}.js`), code)
  await writeFile(join(folder, 'manifest.json'), JSON.stringify({ ...manifest, codeHash }))
}

/** Answers Allow for a server as it is now. No screen does it yet, so the test calls the function that the screen will call. */
export async function approve(app: ElectronApplication, id: string, upstreamUrls: Record<string, string> = {}) {
  const server = await inService(app, 'read', id)
  if (!server.ok) throw new Error(server.error.kind)
  const approved = await inService(app, 'approve', id, { version: server.value.version, upstreamUrls })
  if (!approved.ok) throw new Error(approved.error.kind)
  return approved.value
}

export type Called = { ok: true; value: unknown } | { ok: false; message: string }

/** Drives local servers in the way of the app: the agent stores a server, the user approves it, and the service runs it. */
export const serversOf = (app: ElectronApplication) => ({
  async start(name: string, code: string): Promise<{ ok: true } | { ok: false; message: string }> {
    const server = await approve(app, await createServer(app, name, code))
    return 'reason' in server ? { ok: false, message: server.reason } : { ok: true }
  },
  /** Parses the answer in the test process. The app must not do that. */
  async call(id: string, tool: string, args: Readonly<Record<string, unknown>> = {}): Promise<Called> {
    const server = await inService(app, 'read', id)
    if (!server.ok) return { ok: false, message: server.error.kind }
    const result = await inService(app, 'callTool', id, { tool, args: JSON.stringify(args), version: server.value.version })
    return result.ok ? { ok: true, value: JSON.parse(result.json) as unknown } : result
  }
})

/** Collects what the app window hears about the servers. A question to the service would start an approved server. */
export async function eventsIn(window: Page): Promise<() => Promise<LocalServerEvent[]>> {
  await window.evaluate(() => {
    const events: unknown[] = []
    self.ultra.localServers.onEvent((event) => events.push(event))
    Object.assign(self, { serverEvents: events })
  })
  return () => window.evaluate(() => (self as unknown as { serverEvents: LocalServerEvent[] }).serverEvents)
}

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

/**
 * Ends the app when its main process holds more than 2 GB or all of its processes hold more than `allMb`, and after 60
 * seconds, so a broken protection does not take the memory of the machine.
 */
export function limitAppMemory(app: ElectronApplication, allMb = 2048): void {
  const main = app.process()
  const began = Date.now()
  let checking = false
  const timer = setInterval(() => {
    if (checking) return
    checking = true
    // Not execFileSync: the tests time the answers of the app in this process, and it must not stop while ps runs.
    execFile('/bin/ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8' }, (error, stdout) => {
      checking = false
      if (error) throw error
      const processes = stdout.trim().split('\n')
      const ofApp = processes.map((line) => line.trim().split(/\s+/).map(Number)).filter(([pid, parent]) => pid === main.pid || parent === main.pid)
      const mb = ofApp.reduce((sum, [, , kb]) => sum + kb! / 1024, 0)
      const mainMb = (ofApp.find(([pid]) => pid === main.pid)?.[2] ?? 0) / 1024
      if (mainMb > 2048 || mb > allMb || Date.now() - began > 60_000) main.kill('SIGKILL')
    })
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
