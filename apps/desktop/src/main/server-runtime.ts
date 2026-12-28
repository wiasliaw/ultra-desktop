import { BrowserWindow, session, type Session } from 'electron'
import { z } from 'zod'
import type { LocalServerStatus } from '../shared/local-servers'
import { lockDownSession, lockDownWebContents } from './network-lockdown'
import { SERVER_CSP, SERVER_PAGE_URL, SERVER_SCHEME } from './server-document'
import { TIME_LIMIT_SECONDS } from './server-limits'
import type { Answer, ToolCall } from './server-page'
import pageJs from './server-page?script'
import type { ServerStorage, StorageAnswer } from './server-storage'
import { createPace, type StoragePace } from './storage-pace'
import { createServerWatchdog, type ServerWatchdog, type Watch } from './server-watchdog'
import workerKitJs from './server-worker.js?raw'

/** What the page answers. The process of the page also runs the program, so nothing in an answer is trusted. */
const AnswerSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), json: z.string() }),
  z.object({ ok: z.literal(false), message: z.string() })
])

export type RunStatus = Exclude<LocalServerStatus, { state: 'needs-approval' }>

export interface Program {
  readonly id: string
  readonly code: string
  /** The tools of the manifest. The program must add exactly these. */
  readonly tools: readonly { readonly name: string; readonly inputSchema: unknown }[]
  readonly storage: ServerStorage
  /** Hears the result of the start, and each later change that is not a `stop`. */
  readonly onStatus: (status: RunStatus) => void
}

export interface ServerRuntime {
  /** Runs a program. It keeps its state in memory until its page ends. `onStatus` has the result when the promise resolves. */
  start(program: Program): Promise<void>
  /**
   * Calls one tool of the manifest. When the app ended the program at a limit, the program starts again first. The
   * answer is JSON text from the program: the main process must not parse it (see `Entries` in server-storage.ts).
   */
  call(id: string, tool: string, args: string): Promise<Answer>
  /** Ends a program and frees its id. No change of its storage runs any more when the promise resolves. */
  stop(id: string, reason: string, when: 'now' | 'after-the-call'): Promise<void>
  /** Ends all programs at once, and starts none after that. */
  close(): void
}

interface Page {
  /** Resolves when the program ran once and added its tools. */
  readonly loaded: Promise<void>
  call(request: ToolCall): Promise<Answer>
  /** Resolves with the reason. */
  readonly ended: Promise<string>
  /** The first reason counts. */
  end(reason: string, by: 'limit' | 'app'): void
}

interface Server {
  readonly program: Program
  readonly session: Session
  readonly sessionLocked: Promise<void>
  page?: Page
  /** Settles when the last start or call so far is over. */
  turn: Promise<unknown>
  readonly pace: StoragePace
  /** Settles when the last page so far changes the storage no more. */
  storageWork: Promise<void>
  /** Why this server never runs again: its start failed, or somebody stopped it. */
  over?: string
}

const CRASHED = 'The server stopped.'
const OVERLOADED = 'The app ended all local servers, because its main process was overloaded.'
const APP_QUITS = 'The app quits.'

export function createServerRuntime(): ServerRuntime {
  const servers = new Map<string, Server>()
  const watchdog = createServerWatchdog()
  let closed = false

  // A server does one thing at a time, so a call that waits for another one does
  // not use up its own time. One limit covers the whole turn: the start of the
  // page and the program, when the server does not run, and the tool.
  function takeTurn(server: Server, request?: ToolCall): Promise<Answer> {
    const turn = server.turn.then(async (): Promise<Answer> => {
      if (server.over !== undefined) return { ok: false, message: server.over }
      const page = (server.page ??= openPage(server, watchdog))
      const timer = setTimeout(() => page.end(`The server did not answer within ${TIME_LIMIT_SECONDS} seconds.`, 'limit'), TIME_LIMIT_SECONDS * 1000)
      server.pace.setInCall(true)
      try {
        await page.loaded
        return request ? await page.call(request) : { ok: true, json: 'null' }
      } catch {
        // The page ended, or it broke and gave no valid answer.
        page.end(CRASHED, 'limit')
        return { ok: false, message: await page.ended }
      } finally {
        clearTimeout(timer)
        server.pace.setInCall(false)
      }
    })
    server.turn = turn
    return turn
  }

  return {
    async start(program) {
      if (closed) return program.onStatus({ state: 'stopped', reason: APP_QUITS })
      if (servers.has(program.id)) throw new Error(`The server ${program.id} did not stop yet.`)
      const server: Server = { program, ...openServerSession(program.id), turn: Promise.resolve(), pace: createPace(), storageWork: Promise.resolve() }
      servers.set(program.id, server)
      await takeTurn(server)
    },

    async call(id, tool, args) {
      const server = servers.get(id)
      return server ? takeTurn(server, { tool, args }) : { ok: false, message: 'The server does not run.' }
    },

    async stop(id, reason, when) {
      const server = servers.get(id)
      if (!server) return
      // The calls that wait fail with this reason.
      server.over ??= reason
      if (when === 'after-the-call') await server.turn
      server.page?.end(reason, 'app')
      await server.storageWork
      server.session.protocol.unhandle(SERVER_SCHEME)
      servers.delete(id)
    },

    close() {
      closed = true
      for (const server of servers.values()) {
        server.over = APP_QUITS
        server.page?.end(APP_QUITS, 'app')
      }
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

// The page only starts a Worker. The program runs in the Worker, where no
// document and no window exists: see server-worker.js. Chromium counts the page
// of a window that was never shown as visible, and runs its process at full
// speed. The throttling setting keeps that speed when something shows and hides
// the window. The Mac machines of CI do not show the difference, a real Mac does.
// A view without a window does not work here: its process runs at background
// priority.
function openPage(server: Server, watchdog: ServerWatchdog): Page {
  const { program, pace } = server
  const { code, tools, storage, onStatus } = program
  const window = new BrowserWindow({ show: false, webPreferences: { session: server.session, backgroundThrottling: false } })
  const { webContents } = window
  lockDownWebContents(webContents, undefined)

  let watch: Watch | undefined
  let runs = false
  let over = false
  let resolveEnded: (reason: string) => void
  const ended = new Promise<string>((resolve) => (resolveEnded = resolve))
  const end: Page['end'] = (cause, by) => {
    if (over) return
    over = true
    // The watchdog also ends a server that did nothing wrong. A call can notice the dead process before the event of the
    // window arrives, so the question belongs here.
    const overloaded = watch?.endedForAll() === true
    const reason = overloaded && by !== 'app' ? OVERLOADED : cause
    resolveEnded(reason)
    watch?.stop()
    server.page = undefined
    // This also ends the process of a program in an endless loop.
    window.destroy()
    if (by === 'app') return
    // Each other start that fails would fail again.
    const failedStart = !runs && !overloaded
    if (failedStart) server.over = reason
    onStatus(failedStart ? { state: 'error', cause: 'program', reason } : { state: 'stopped', reason })
  }
  webContents.once('render-process-gone', () => end(CRASHED, 'limit'))

  const gone = ended.then((reason) => Promise.reject(new Error(reason)))
  gone.catch(() => undefined)
  const untilEnd = <T>(work: Promise<T>): Promise<T> => Promise.race([work, gone])
  const inPage = (script: string): Promise<unknown> => untilEnd(webContents.executeJavaScript(script))

  // The program changes its storage at any time, also between two calls. The
  // main process takes one step, works on it, and only then asks for the next
  // one, so a program cannot send faster than the main process works. The
  // question for the next step carries the answers to the last one, so the page
  // knows at once what is on the disk. The storage belongs to this window: no
  // request names a server.
  const serveStorage = async () => {
    let answers: StorageAnswer[] = []
    for (;;) {
      const step = await inPage(`nextStorageStep(${JSON.stringify(answers)})`)
      await untilEnd(pace.untilCredit())
      answers = await pace.spend(() => storage.change(step))
    }
  }

  const load = async () => {
    // The last page of this server can still write to the storage.
    await untilEnd(server.storageWork)
    await untilEnd(server.sessionLocked)
    await untilEnd(window.loadURL(SERVER_PAGE_URL))
    watch = watchdog.watch(webContents.getOSProcessId(), (reason) => end(reason, 'limit'))
    await inPage(`${pageJs}\nstartWorker(${JSON.stringify(workerKitJs)}, ${JSON.stringify(JSON.stringify(tools))}, ${JSON.stringify(await storage.json())})`)
    server.storageWork = serveStorage().catch(() => end(CRASHED, 'limit'))
    const answer = AnswerSchema.parse(await inPage(`load(${JSON.stringify(code)})`))
    if (!answer.ok) {
      end(answer.message, 'limit')
      return gone
    }
    runs = true
    onStatus({ state: 'running' })
  }
  const loaded = load()
  loaded.catch(() => undefined)
  return { loaded, call: async (request) => AnswerSchema.parse(await inPage(`call(${JSON.stringify(request)})`)), ended, end }
}
