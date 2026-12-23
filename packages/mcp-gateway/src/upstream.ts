import { ProtocolError, SdkHttpError, type Client, type FetchLike, type Tool } from '@modelcontextprotocol/client'
import {
  isExpired,
  isRefreshRejected,
  refreshCredentials,
  withoutSecrets,
  type Credentials,
  type CredentialStore
} from './credentials.ts'
import { describe, GatewayFailure } from './errors.ts'
import { openSession, REQUEST_TIMEOUT_MS, withBearer } from './mcp-session.ts'
import { createQueue } from './queue.ts'
import type { Connector, GatewayError, GatewayResult, Logger, ToolInfo, ToolResult } from './types.ts'

const TOOL_CALL_TIMEOUT_MS = 5 * 60_000

export interface Upstream {
  readonly needsReauth: boolean
  readonly wasRejected: boolean
  listTools(): Promise<GatewayResult<readonly ToolInfo[]>>
  callTool(tool: string, args: Readonly<Record<string, unknown>>): Promise<GatewayResult<ToolResult>>
  resume(credentials: Credentials | undefined, signal: AbortSignal): Promise<void>
  dispose(): Promise<void>
}

class ReauthorizationNeeded extends GatewayFailure {
  constructor() {
    super('the server needs a new authorization')
  }
}

class Disposed extends GatewayFailure {
  constructor() {
    super('the connector was removed')
  }
}

export function createUpstream(options: {
  readonly connector: Connector
  readonly credentials: CredentialStore
  readonly now: () => number
  readonly log: Logger
  readonly onStateChange: () => void
}): Upstream {
  const { connector, credentials, now, log, onStateChange } = options
  const { id, name, url } = connector
  const exclusive = createQueue()
  let session: Promise<Client> | undefined
  let needsReauth = false
  let wasRejected = false
  let disposed = false

  function setNeedsReauth(value: boolean): void {
    if (needsReauth === value) return
    needsReauth = value
    onStateChange()
  }

  function accessToken(rejected?: { readonly token: string | undefined }): Promise<string | undefined> {
    return exclusive(async () => {
      if (disposed) throw new Disposed()
      const stored = await credentials.load()
      if (!stored) {
        if (rejected) throw new ReauthorizationNeeded()
        return undefined
      }
      const token = stored.tokens.access_token
      if (token !== rejected?.token && !isExpired(stored, now())) return token
      try {
        const refreshed = await refreshCredentials(stored, now)
        await credentials.save(refreshed)
        log.info(`${id}: access token refreshed`)
        return refreshed.tokens.access_token
      } catch (error) {
        log.warn(`${id}: token refresh failed (${describe(error)})`)
        if (isRefreshRejected(error)) throw new ReauthorizationNeeded()
        throw new GatewayFailure(`the access token could not be refreshed (${describe(error)})`)
      }
    })
  }

  const authorizedFetch: FetchLike = async (input, init) => {
    const token = await accessToken()
    const first = await fetch(input, withBearer(init, token))
    if (first.status !== 401) return first
    await first.body?.cancel()
    const second = await fetch(input, withBearer(init, await accessToken({ token })))
    if (second.status === 401) {
      await second.body?.cancel()
      throw new ReauthorizationNeeded()
    }
    return second
  }

  async function withSession<T>(operation: (client: Client) => Promise<T>, mayRetry = true): Promise<T> {
    const reused = session !== undefined
    const current = (session ??= openSession(url, authorizedFetch))
    let client: Client | undefined
    try {
      client = await current
      return await operation(client)
    } catch (error) {
      if (client && error instanceof ProtocolError) throw error
      if (session === current) session = undefined
      if (reused && mayRetry && isSessionRejected(error)) return withSession(operation, false)
      throw error
    }
  }

  async function request<T>(operation: (client: Client) => Promise<T>): Promise<GatewayResult<T>> {
    try {
      const value = await withSession(operation)
      setNeedsReauth(false)
      return { ok: true, value }
    } catch (error) {
      if (disposed) return failure('unknown_connector', `The connector "${name}" was removed.`)
      if (error instanceof ReauthorizationNeeded) {
        wasRejected = true
        setNeedsReauth(true)
        return failure('needs_reauth', `"${name}" needs a new sign-in.`)
      }
      log.warn(`${id}: request failed (${describe(error)})`)
      return failure('upstream_failed', `"${name}" did not complete the request: ${await detailOf(error)}`)
    }
  }

  async function detailOf(error: unknown): Promise<string> {
    if (!(error instanceof ProtocolError)) return describe(error)
    const stored = await credentials.load()
    return stored ? withoutSecrets(error.message, stored) : error.message
  }

  return {
    get needsReauth() {
      return needsReauth
    },

    get wasRejected() {
      return wasRejected
    },

    listTools() {
      return request(async (client) => {
        // A cached listing would make callTool check results against it and reject some of them.
        const { tools } = await client.listTools(undefined, { cacheMode: 'bypass', timeout: REQUEST_TIMEOUT_MS })
        return tools.map(toToolInfo)
      })
    },

    callTool(tool, args) {
      return request((client) => client.callTool({ name: tool, arguments: { ...args } }, { timeout: TOOL_CALL_TIMEOUT_MS }))
    },

    resume(next, signal) {
      return exclusive(async () => {
        if (disposed) throw new Disposed()
        signal.throwIfAborted()
        if (next) await credentials.save(next)
        session = undefined
        needsReauth = false
        wasRejected = false
      })
    },

    async dispose() {
      await exclusive(async () => {
        await credentials.clear()
        disposed = true
      })
      const closing = session
      session = undefined
      await closing?.then((client) => client.close()).catch(() => undefined)
    }
  }
}

function toToolInfo({ name, title, description, inputSchema, annotations }: Tool): ToolInfo {
  return {
    name,
    ...(title !== undefined && { title }),
    ...(description !== undefined && { description }),
    inputSchema,
    ...(annotations !== undefined && { annotations })
  }
}

function isSessionRejected(error: unknown): boolean {
  return error instanceof SdkHttpError && (error.status === 404 || error.status === 400)
}

function failure(kind: GatewayError['kind'], message: string): { readonly ok: false; readonly error: GatewayError } {
  return { ok: false, error: { kind, message } }
}
