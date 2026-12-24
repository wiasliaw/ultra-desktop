import { BrowserWindow, session, type Session } from 'electron'
import { z } from 'zod'
import { lockDownSession, lockDownWebContents } from './network-lockdown'
import { SERVER_CSP, SERVER_PAGE_URL, SERVER_SCHEME } from './server-document'
import pageKitJs from './server-page.js?raw'
import { createServerWatchdog, type ServerWatchdog } from './server-watchdog'
import workerKitJs from './server-worker.js?raw'

const TIME_LIMIT_SECONDS = 10
const MAX_ANSWER_LENGTH = 5_000_000

/** What the page answers. The process of the page also runs the program, so nothing in an answer is trusted. */
const Answer = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), json: z.string().optional() }),
  z.object({ ok: z.literal(false), message: z.string() })
])

interface Failure {
  readonly ok: false
  readonly message: string
}

type Result = { readonly ok: true; readonly value: unknown } | Failure

interface ToolCall {
  readonly tool: string
  /** JSON. */
  readonly args: string
}

interface Page {
  /** The answer of the program after it ran once. Its tools exist when the answer is ok. */
  readonly loaded: Promise<Result>
  call(request: ToolCall): Promise<Result>
  /** Rejects with the reason when the page ends. */
  readonly ended: Promise<never>
  /** The first reason counts. */
  end(reason: string): void
}

interface Server {
  readonly id: string
  readonly code: string
  readonly session: Session
  readonly sessionLocked: Promise<void>
  page?: Page
  /** Settles when the last start or call so far is over. */
  turn: Promise<unknown>
}

export interface ServerRuntime {
  /** Runs the program of a server. The program keeps its state in memory until its page ends. */
  start(id: string, code: string): Promise<{ readonly ok: true } | Failure>
  /** Calls one tool. When the page ended, for example after an endless loop, the program starts again first. */
  call(id: string, tool: string, args: Record<string, unknown>): Promise<{ readonly ok: true; readonly value: unknown } | Failure>
}

export function createServerRuntime(): ServerRuntime {
  const servers = new Map<string, Server>()
  const watchdog = createServerWatchdog()

  // A server does one thing at a time, so a call that waits for another one does
  // not use up its own time. One limit covers the whole turn: the start of the
  // page and the program, when the server does not run, and the tool.
  function takeTurn(server: Server, request?: ToolCall): Promise<Result> {
    const turn = server.turn.then(async (): Promise<Result> => {
      if (servers.get(server.id) !== server) return noServer(server.id)
      const page = (server.page ??= openPage(server, watchdog))
      const timer = setTimeout(() => page.end(`The server did not answer within ${TIME_LIMIT_SECONDS} seconds.`), TIME_LIMIT_SECONDS * 1000)
      try {
        const loaded = await page.loaded
        if (!loaded.ok) page.end(loaded.message)
        return loaded.ok && request ? await page.call(request) : loaded
      } catch {
        // The page ended, or it broke and gave no valid answer.
        page.end('The server stopped.')
        return page.ended.catch((reason: Error) => ({ ok: false, message: reason.message }))
      } finally {
        clearTimeout(timer)
      }
    })
    server.turn = turn
    return turn
  }

  return {
    async start(id, code) {
      if (servers.has(id)) return { ok: false, message: `The server ${id} already exists.` }
      const server: Server = { id, code, ...openServerSession(id), turn: Promise.resolve() }
      servers.set(id, server)
      const started = await takeTurn(server)
      if (started.ok) return { ok: true }
      // A corrected program can start with the same id.
      servers.delete(id)
      server.session.protocol.unhandle(SERVER_SCHEME)
      return started
    },

    async call(id, tool, args) {
      const server = servers.get(id)
      if (!server) return noServer(id)
      return takeTurn(server, { tool, args: JSON.stringify(args) })
    }
  }
}

const noServer = (id: string): Failure => ({ ok: false, message: `No server has the id ${id}.` })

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

// The page only starts a Worker. The program runs in the Worker, where no
// document and no window exists: see server-worker.js. Chromium counts the page
// of a window that was never shown as visible, and runs its process at full
// speed. The throttling setting keeps that speed when something shows and hides
// the window. The Mac machines of CI do not show the difference, a real Mac does.
// A view without a window does not work here: its process runs at background
// priority.
function openPage(server: Server, watchdog: ServerWatchdog): Page {
  const window = new BrowserWindow({ show: false, webPreferences: { session: server.session, backgroundThrottling: false } })
  const { webContents } = window
  lockDownWebContents(webContents, undefined)

  let stopWatching: (() => void) | undefined
  let reject: (reason: Error) => void
  const ended = new Promise<never>((_resolve, rejectEnded) => (reject = rejectEnded))
  ended.catch(() => undefined)
  const end = (reason: string) => {
    reject(new Error(reason))
    stopWatching?.()
    if (server.page === page) server.page = undefined
    // This also ends the process of a program in an endless loop.
    window.destroy()
  }
  webContents.once('render-process-gone', () => end('The server stopped.'))

  const untilEnd = <T>(work: Promise<T>): Promise<T> => Promise.race([work, ended])
  const ask = async (request: string | ToolCall): Promise<Result> => {
    const answer = Answer.parse(await untilEnd(webContents.executeJavaScript(`ask(${JSON.stringify(request)})`)))
    if (!answer.ok) return answer
    return { ok: true, value: answer.json === undefined ? undefined : (JSON.parse(answer.json) as unknown) }
  }

  const load = async () => {
    await untilEnd(server.sessionLocked)
    await untilEnd(window.loadURL(SERVER_PAGE_URL))
    stopWatching = watchdog.watch(webContents.getOSProcessId(), end)
    await untilEnd(webContents.executeJavaScript(`(${pageKitJs})(${JSON.stringify(workerKitJs)}, ${MAX_ANSWER_LENGTH})`))
    return ask(server.code)
  }
  const page: Page = { loaded: load(), call: ask, ended, end }
  return page
}
