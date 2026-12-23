import { AuthorizationDenied } from './authorize.ts'
import { connectToServer, Unreachable, type Connection } from './connect.ts'
import { connectorId } from './connector-id.ts'
import { createCredentialStore } from './credentials.ts'
import { describe, GatewayFailure, messageOf } from './errors.ts'
import { createQueue } from './queue.ts'
import type { SecretStore } from './secret-store.ts'
import type {
  AddConnectorError,
  ConnectError,
  Connector,
  ConnectorListStore,
  ConnectorStatus,
  ConnectResult,
  GatewayResult,
  Logger,
  McpGateway
} from './types.ts'
import { createUpstream, type Upstream } from './upstream.ts'
import { isSameServer, parseServerUrl } from './urls.ts'

const AUTHORIZATION_TIMEOUT_MS = 5 * 60_000

interface Entry {
  readonly connector: Connector
  readonly upstream: Upstream
  reconnecting: { readonly result: Promise<ConnectResult>; readonly cancel: AbortController } | undefined
}

class Duplicate extends GatewayFailure {}

export function createMcpGateway(options: {
  readonly secretStore: SecretStore
  readonly connectorStore: ConnectorListStore
  readonly reservedIds?: readonly string[]
  readonly openBrowser: (url: string) => Promise<void>
  readonly log: Logger
  readonly now?: () => number
}): McpGateway {
  const { secretStore, connectorStore, reservedIds = [], openBrowser, log, now = Date.now } = options
  const exclusive = createQueue()
  const listeners = new Set<() => void>()
  let entries: readonly Entry[] = []
  let loading: Promise<void> | undefined
  let announced = ''

  function createEntry(connector: Connector): Entry {
    const credentials = createCredentialStore(secretStore, connector, log)
    const upstream = createUpstream({ connector, credentials, now, log, onStateChange: announce })
    return { connector, upstream, reconnecting: undefined }
  }

  function loaded(): Promise<void> {
    loading ??= connectorStore.load().then(
      (connectors) => {
        entries = connectors.map(({ id, name, url }) => createEntry({ id, name, url }))
        announced = JSON.stringify(statuses())
      },
      (error: unknown) => {
        loading = undefined
        throw new GatewayFailure(`the connector list could not be loaded: ${messageOf(error)}`)
      }
    )
    return loading
  }

  async function find(id: string): Promise<Entry | undefined> {
    await loaded()
    return entries.find((entry) => entry.connector.id === id)
  }

  async function saveEntries(next: readonly Entry[]): Promise<void> {
    try {
      await connectorStore.save(next.map((entry) => entry.connector))
    } catch (error) {
      throw new GatewayFailure(`the connector list could not be saved: ${messageOf(error)}`)
    }
    entries = next
  }

  function statuses(): readonly ConnectorStatus[] {
    return entries.map(({ connector, upstream, reconnecting }) => ({
      ...connector,
      state: reconnecting ? 'authorizing' : upstream.needsReauth ? 'needs_reauth' : 'connected'
    }))
  }

  function announce(): void {
    const current = JSON.stringify(statuses())
    if (current === announced) return
    announced = current
    for (const listener of listeners) {
      try {
        listener()
      } catch (error) {
        log.warn(`a change listener failed (${describe(error)})`)
      }
    }
  }

  function isListed(url: string): boolean {
    return entries.some((entry) => isSameServer(entry.connector.url, url))
  }

  async function register(url: string, { serverInfo, credentials }: Connection, signal: AbortSignal): Promise<Connector> {
    return exclusive(async () => {
      signal.throwIfAborted()
      if (isListed(url)) throw new Duplicate()
      const taken = new Set([...reservedIds, ...entries.map((entry) => entry.connector.id)])
      const connector: Connector = {
        id: connectorId(serverInfo?.name, taken),
        name: serverInfo?.title || serverInfo?.name || new URL(url).hostname,
        url
      }
      const store = createCredentialStore(secretStore, connector, log)
      try {
        if (credentials) await store.save(credentials)
        await saveEntries([...entries, createEntry(connector)])
      } catch (error) {
        await store.clear().catch(() => undefined)
        throw error
      }
      return connector
    })
  }

  async function runReconnect({ connector, upstream }: Entry, cancel: AbortSignal): Promise<ConnectResult> {
    const signal = withTimeout(cancel)
    const { id, url } = connector
    log.info(`${id}: starting authorization`)
    try {
      const { credentials } = await connectToServer({
        serverUrl: url,
        forceAuthorization: upstream.wasRejected,
        openBrowser,
        now,
        signal
      })
      await upstream.resume(credentials, signal)
      log.info(`${id}: authorization complete`)
      return { ok: true }
    } catch (error) {
      const reason = connectError(error, cancel, signal)
      log.warn(`${id}: authorization ${reason} (${describe(error)})`)
      return { ok: false, error: reason, message: connectMessage(reason, error) }
    }
  }

  return {
    async list() {
      await loaded()
      return statuses()
    },

    async add(input, { signal: cancel } = {}) {
      const url = parseServerUrl(input)
      if (!url) return addFailure('invalid_url', 'Enter an https URL, or an http URL that points to this computer.')
      const signal = withTimeout(cancel)
      const { host } = new URL(url)
      try {
        await loaded()
        if (isListed(url)) throw new Duplicate()
        log.info(`adding the server at ${host}`)
        const connection = await connectToServer({ serverUrl: url, forceAuthorization: false, openBrowser, now, signal })
        const connector = await register(url, connection, signal)
        log.info(`${connector.id}: connector added`)
        announce()
        return { ok: true, connector }
      } catch (error) {
        if (error instanceof Duplicate) return addFailure('duplicate', 'A connector with this URL already exists.')
        const reason = connectError(error, cancel, signal)
        log.warn(`could not add the server at ${host}: ${reason} (${describe(error)})`)
        const unreachable = reason === 'failed' && error instanceof Unreachable
        return addFailure(unreachable ? 'unreachable' : reason, connectMessage(reason, error))
      }
    },

    async reconnect(id, { signal } = {}) {
      const entry = await find(id)
      if (!entry) return { ok: false, error: 'failed', message: unknownConnector(id) }
      if (!entry.reconnecting) {
        const cancel = new AbortController()
        const result = runReconnect(entry, cancel.signal).finally(() => {
          entry.reconnecting = undefined
          announce()
        })
        entry.reconnecting = { result, cancel }
        announce()
      }
      const { result, cancel } = entry.reconnecting
      const abort = () => cancel.abort()
      if (signal?.aborted) abort()
      signal?.addEventListener('abort', abort, { once: true })
      return result.finally(() => signal?.removeEventListener('abort', abort))
    },

    async remove(id) {
      const entry = await find(id)
      if (!entry) return
      entry.reconnecting?.cancel.abort()
      await entry.reconnecting?.result
      await exclusive(async () => {
        if (!entries.includes(entry)) return
        const before = entries
        await saveEntries(entries.filter((other) => other !== entry))
        try {
          await entry.upstream.dispose()
        } catch (error) {
          await saveEntries(before)
          throw new GatewayFailure(`the credentials could not be deleted (${describe(error)})`)
        }
        log.info(`${id}: connector removed; stored credentials deleted`)
      })
      announce()
    },

    async listTools(id) {
      return (await find(id))?.upstream.listTools() ?? unknownConnectorResult(id)
    },

    async callTool(id, tool, args) {
      return (await find(id))?.upstream.callTool(tool, args) ?? unknownConnectorResult(id)
    },

    onChange(listener) {
      const subscription = () => listener()
      listeners.add(subscription)
      return () => {
        listeners.delete(subscription)
      }
    }
  }
}

function withTimeout(cancel: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(AUTHORIZATION_TIMEOUT_MS)
  return cancel ? AbortSignal.any([cancel, timeout]) : timeout
}

function connectError(error: unknown, cancel: AbortSignal | undefined, signal: AbortSignal): ConnectError {
  if (cancel?.aborted) return 'cancelled'
  if (signal.aborted) return 'timed_out'
  return error instanceof AuthorizationDenied ? 'denied' : 'failed'
}

function connectMessage(reason: ConnectError, error: unknown): string {
  switch (reason) {
    case 'cancelled':
      return 'The connection was cancelled.'
    case 'timed_out':
      return 'The sign-in took too long. Try again.'
    case 'denied':
      return 'Access was denied in the browser.'
    case 'failed':
      return `The connection failed: ${describe(error)}.`
  }
}

function addFailure(error: AddConnectorError, message: string) {
  return { ok: false, error, message } as const
}

function unknownConnector(id: string): string {
  return `No connector has the id "${id}".`
}

function unknownConnectorResult(id: string): GatewayResult<never> {
  return { ok: false, error: { kind: 'unknown_connector', message: unknownConnector(id) } }
}
