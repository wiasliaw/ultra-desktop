import { BrowserWindow, session, type Session } from 'electron'
import { z } from 'zod'
import { lockDownSession, lockDownWebContents } from './network-lockdown'
import { SERVER_CSP, SERVER_PAGE_URL, SERVER_SCHEME } from './server-document'
import kitJs from './server-kit.js?raw'
import { createServerWatchdog } from './server-watchdog'

const TIME_LIMIT_SECONDS = 10

// Added to the first form to measure what the watchdog does alone. See floods/README.md.
const watchdog = createServerWatchdog()

/** What the kit in the page answers. The program can replace the kit, so nothing in an answer is trusted. */
const Answer = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), json: z.string().optional() }),
  z.object({ ok: z.literal(false), message: z.string() })
])

interface Failure {
  readonly ok: false
  readonly message: string
}

interface Page {
  /** Settles when the program ran once and its tools exist. */
  readonly ready: Promise<void>
  /** Rejects with the reason when the page ends. */
  readonly ended: Promise<never>
  /** Runs a script in the page. Ends the page when the script does not settle within the time limit. */
  run(script: string): Promise<z.infer<typeof Answer>>
  /** The first reason counts. */
  end(reason: string): void
}

interface Server {
  readonly code: string
  readonly session: Session
  readonly sessionLocked: Promise<void>
  page?: Page
}

export interface ServerRuntime {
  /** Runs the program of a server. The program keeps its state in memory until its page ends. */
  start(id: string, code: string): Promise<{ readonly ok: true } | Failure>
  /** Calls one tool. When the page ended, for example after an endless loop, the program starts again first. */
  call(id: string, tool: string, args: Record<string, unknown>): Promise<{ readonly ok: true; readonly value: unknown } | Failure>
}

export function createServerRuntime(): ServerRuntime {
  const servers = new Map<string, Server>()

  // The kit answers for each error of a tool. A page that gives no answer is
  // broken, so it ends and the next call opens a new one.
  async function withPage<T>(server: Server, work: (page: Page) => Promise<T>): Promise<T | Failure> {
    const page = (server.page ??= openPage(server))
    try {
      await page.ready
      return await work(page)
    } catch {
      page.end('The server stopped.')
      return page.ended.catch((reason: Error) => ({ ok: false, message: reason.message }))
    }
  }

  return {
    async start(id, code) {
      if (servers.has(id)) return { ok: false, message: `The server ${id} already exists.` }
      const server: Server = { code, ...openServerSession(id) }
      servers.set(id, server)
      return withPage(server, async () => ({ ok: true }))
    },

    async call(id, tool, args) {
      const server = servers.get(id)
      if (!server) return { ok: false, message: `No server has the id ${id}.` }
      return withPage(server, async (page) => {
        const answer = await page.run(`ultra.runTool(${JSON.stringify(tool)}, ${JSON.stringify(JSON.stringify(args))})`)
        if (!answer.ok) return answer
        return { ok: true, value: answer.json === undefined ? undefined : (JSON.parse(answer.json) as unknown) }
      })
    }
  }
}

// Each server has a session of its own, in memory. Two servers share no
// process and no storage, and no server is in the session of the app window.
function openServerSession(id: string): Pick<Server, 'session' | 'sessionLocked'> {
  const own = session.fromPartition(`server-${id}`)
  own.protocol.handle(
    SERVER_SCHEME,
    () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': SERVER_CSP } })
  )
  return { session: own, sessionLocked: lockDownSession(own, undefined) }
}

// Chromium counts the page of a window that was never shown as visible, and
// runs it at full speed. The throttling setting keeps that speed when
// something shows and hides the window. A view without a window does not work
// here: its process runs at background priority.
function openPage(server: Server): Page {
  const window = new BrowserWindow({ show: false, webPreferences: { session: server.session, backgroundThrottling: false } })
  const { webContents } = window
  lockDownWebContents(webContents, undefined)

  let reject: (reason: Error) => void
  const ended = new Promise<never>((_resolve, rejectEnded) => (reject = rejectEnded))
  ended.catch(() => undefined)
  const end = (reason: string) => {
    reject(new Error(reason))
    if (server.page === page) server.page = undefined
    // This also ends the process of a program in an endless loop.
    window.destroy()
  }
  webContents.once('render-process-gone', () => end('The server stopped.'))
  window.once('closed', () => end('The server stopped.'))

  const withinLimit = async <T>(work: () => Promise<T>): Promise<T> => {
    if (window.isDestroyed()) return ended
    const timer = setTimeout(() => end(`The server did not answer within ${TIME_LIMIT_SECONDS} seconds.`), TIME_LIMIT_SECONDS * 1000)
    try {
      return await Promise.race([work(), ended])
    } finally {
      clearTimeout(timer)
    }
  }
  const evaluate = (script: string) => withinLimit<unknown>(() => webContents.executeJavaScript(script))
  const run = async (script: string) => Answer.parse(await evaluate(script))

  const load = async () => {
    await server.sessionLocked
    await withinLimit(() => window.loadURL(SERVER_PAGE_URL))
    watchdog.watch(webContents.getOSProcessId(), end)
    await evaluate(kitJs)
    // The kit records why a program does not run, with the line. The rejection has no detail.
    await evaluate(`${server.code}\n;undefined`).catch(() => undefined)
    const loaded = await run('ultra.loadResult()')
    if (loaded.ok) return
    end(loaded.message)
    await ended
  }
  const page: Page = { ready: load(), ended, run, end }
  return page
}
