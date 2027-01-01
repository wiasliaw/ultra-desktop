import type { LocalServerEvent, LocalServerStatus } from '../shared/local-servers'
import type { RunStatus, ServerRuntime } from './server-runtime'
import { openStorage } from './server-storage'
import { dataFiles, isApproved, type ConnectorUrls, type ServerId, type ServerStore, type StoredServer } from './server-store'

export type CallResult =
  /**
   * `json` is JSON text that the program made. Do not parse it in the main process: a text of a few megabytes can hold
   * millions of values, and the memory for them ends the other servers.
   */
  { readonly ok: true; readonly json: string } | { readonly ok: false; readonly message: string }

export interface ToolCall {
  readonly tool: string
  /**
   * The JSON text of one object. The page of the server parses it. The main process keeps it until the call ends, so it
   * must not build the object: a text of 1 MB can hold hundreds of thousands of values, and the memory for them ends the
   * other servers.
   */
  readonly args: string
  /** The version that the caller checked. The call runs on this version or not at all. */
  readonly version: string
}

/** The programs that run now. The work on one server must run one at a time. */
export interface ServerRuns {
  /** Starts or stops the program, so that it matches the stored server and its approval. No other function starts one. */
  settle(server: StoredServer): Promise<LocalServerStatus>
  stop(id: ServerId, reason: string, when: 'now' | 'after-the-call'): Promise<void>
  /** Puts a call into the queue of the server and returns at once. The result comes later. */
  call(server: StoredServer, call: ToolCall): Promise<{ readonly result: Promise<CallResult> }>
  /** The stored server of an approved program, also when that program stopped or did not start. */
  serverOf(id: string): StoredServer | undefined
  announceRemoval(id: ServerId): void
  /** Ends all programs at once. */
  close(): void
}

interface Run {
  server: StoredServer
  status: RunStatus
}

export function createServerRuns(options: {
  readonly store: ServerStore
  readonly runtime: ServerRuntime
  readonly connectorUrls: () => Promise<ConnectorUrls>
  readonly emit: (event: LocalServerEvent) => void
  readonly log: Pick<Console, 'warn'>
}): ServerRuns {
  const { store, runtime, connectorUrls, emit, log } = options
  const runs = new Map<string, Run>()
  const announced = new Map<string, string>()

  function announce({ manifest: { id }, version }: StoredServer, status: LocalServerStatus): void {
    const event: LocalServerEvent = { id, version, ...status }
    const text = JSON.stringify(event)
    if (announced.get(id) === text) return
    announced.set(id, text)
    emit(event)
  }

  async function start(server: StoredServer): Promise<RunStatus> {
    const { id, tools } = server.manifest
    const run: Run = { server, status: { state: 'stopped', reason: 'The server did not start yet.' } }
    runs.set(id, run)
    const onStatus = (status: RunStatus) => {
      run.status = status
      if (runs.get(id) === run) announce(server, status)
    }
    const storage = await openStorage(dataFiles(store, id).storage, log)
    if (storage.ok) await runtime.start({ id, code: server.code, tools, storage: storage.value, onStatus })
    else onStatus({ state: 'error', cause: 'data', reason: `The app cannot read the data of the server. ${storage.error} Import or restore its data.` })
    return run.status
  }

  async function stop(id: ServerId, reason: string, when: 'now' | 'after-the-call'): Promise<void> {
    runs.delete(id)
    await runtime.stop(id, reason, when)
  }

  async function settle(server: StoredServer): Promise<LocalServerStatus> {
    const { id, upstream } = server.manifest
    const run = runs.get(id)
    // A list of connectors that cannot be read holds only the servers that use one.
    if (!isApproved(server, upstream.length === 0 ? new Map() : await connectorUrls())) {
      if (run) await stop(id, 'The server needs a new approval.', 'after-the-call')
      const status = { state: 'needs-approval' } as const
      announce(server, status)
      return status
    }
    if (run?.server.version === server.version) {
      // The approval can be a newer one.
      run.server = server
      return run.status
    }
    if (run) await stop(id, 'The server changed.', 'after-the-call')
    return start(server)
  }

  return {
    settle,
    stop,

    async call(server, { tool, args, version }) {
      const refuse = (message: string) => ({ result: Promise.resolve({ ok: false, message } as const) })
      const status = await settle(server)
      if (status.state === 'needs-approval') return refuse('The user did not approve this server yet.')
      if (server.version !== version) return refuse('The server changed after this call was checked. Read its tools again and repeat the call.')
      const { tools } = server.manifest
      if (!tools.some(({ name }) => name === tool)) return refuse(`This server has no tool ${tool}. Its tools: ${tools.map(({ name }) => name).join(', ')}.`)
      if (status.state === 'error') return refuse(`The server did not start. ${status.reason}`)
      return { result: runtime.call(server.manifest.id, tool, args) }
    },

    serverOf: (id) => runs.get(id)?.server,

    announceRemoval(id) {
      announced.delete(id)
      emit({ id, state: 'removed' })
    },

    close: () => runtime.close()
  }
}
