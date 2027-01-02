import {
  client,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type ClientConnection,
  type InitializeResponse,
  type McpServer,
  type NewSessionRequest,
  type PermissionOption,
  type RequestPermissionOutcome,
  type ResumeSessionRequest,
  type SessionUpdate,
  type StopReason
} from '@agentclientprotocol/sdk'
import { setTimeout as sleep } from 'node:timers/promises'
import { startAgentProcess, type AgentExit, type AgentProcess } from './agent-process.ts'

export interface AgentDefinition {
  readonly id: string
  readonly command: string
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly sessionMeta?: Readonly<Record<string, unknown>>
}

export interface McpServerConfig {
  readonly name: string
  readonly url: string
  readonly headers: readonly { readonly name: string; readonly value: string }[]
}

export interface Logger {
  info(message: string): void
  warn(message: string): void
}

export type AgentUpdate =
  | { readonly type: 'message'; readonly text: string }
  | { readonly type: 'thought'; readonly text: string }

/** A value that a session/resume request sets, in the form of session/set_config_option. */
export interface ConfigOptionValue {
  readonly configId: string
  readonly value: string
}

export interface AgentSession {
  /** The ACP session id. A later process resumes the session with it. */
  readonly sessionId: string
  prompt(text: string, onUpdate: (update: AgentUpdate) => void): Promise<{ readonly stopReason: StopReason }>
  cancel(): Promise<void>
  close(): Promise<void>
  readonly exited: Promise<AgentExit>
}

export class AgentStartError extends Error {
  override readonly name = 'AgentStartError'
}

export class AgentExitedError extends Error {
  override readonly name = 'AgentExitedError'
  readonly exit: AgentExit

  constructor(exit: AgentExit, connectionFailure?: string) {
    super(`the agent process ${describeExit(exit, connectionFailure)}`)
    this.exit = exit
  }
}

const DEFAULT_START_TIMEOUT_MS = 60_000
const MIN_SECRET_LENGTH = 8

function describeExit({ code, signal }: AgentExit, connectionFailure?: string): string {
  const exit = signal ? `was stopped by ${signal}` : `exited with code ${code}`
  return connectionFailure ? `${exit} after the connection failed: ${connectionFailure}` : exit
}

function describeError(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error)
  }
  const details = error instanceof RequestError ? (error.data as { details?: unknown } | undefined)?.details : undefined
  return typeof details === 'string' ? `${error.message}: ${details}` : error.message
}

function createRedactor(mcpServers: readonly McpServerConfig[]): (text: string) => string {
  const secrets = mcpServers
    .flatMap((server) => server.headers)
    .flatMap(({ value }) => [value, value.slice(value.indexOf(' ') + 1)])
    .filter((secret) => secret.length >= MIN_SECRET_LENGTH)
    .sort((a, b) => b.length - a.length)
  return (text) => secrets.reduce((result, secret) => result.replaceAll(secret, '[redacted]'), text)
}

function toAgentUpdate(update: SessionUpdate): AgentUpdate | undefined {
  if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
    return { type: 'message', text: update.content.text }
  }
  if (update.sessionUpdate === 'agent_thought_chunk' && update.content.type === 'text') {
    return { type: 'thought', text: update.content.text }
  }
  return undefined
}

function refuse(options: readonly PermissionOption[]): RequestPermissionOutcome {
  const reject =
    options.find((option) => option.kind === 'reject_once') ?? options.find((option) => option.kind === 'reject_always')
  return reject ? { outcome: 'selected', optionId: reject.optionId } : { outcome: 'cancelled' }
}

function toHttpServer({ name, url, headers }: McpServerConfig): McpServer {
  return { type: 'http', name, url, headers: headers.map((header) => ({ name: header.name, value: header.value })) }
}

function streamOf({ stdin, stdout }: AgentProcess) {
  const input = new WritableStream<Uint8Array>({
    write: (chunk) => new Promise((resolve) => stdin.write(chunk, () => resolve()))
  })
  // Built by hand: ReadableStream.from is missing from the DOM types that the
  // desktop app compiles this file with.
  const chunks = stdout[Symbol.asyncIterator]()
  const output = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await chunks.next()
      if (done) {
        controller.close()
      } else {
        controller.enqueue(value)
      }
    },
    cancel(reason) {
      stdout.destroy(reason)
    }
  })
  return ndJsonStream(input, output)
}

type Connection = ClientConnection['agent']

async function initialize(agent: Connection): Promise<InitializeResponse> {
  const response = await agent.request(methods.agent.initialize, {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }
  })
  if (response.protocolVersion !== PROTOCOL_VERSION) {
    throw new Error(`it speaks ACP version ${response.protocolVersion}, not ${PROTOCOL_VERSION}`)
  }
  if (!response.agentCapabilities?.mcpCapabilities?.http) {
    throw new Error('it does not support MCP servers over HTTP')
  }
  return response
}

/** How a process gets its session: a new one, or one that an earlier process had. */
type SessionStart =
  | { readonly type: 'new' }
  | { readonly type: 'resume'; readonly sessionId: string; readonly configOptions: readonly ConfigOptionValue[] }

async function openSession(
  { agent }: ClientConnection,
  cwd: string,
  mcpServers: readonly McpServerConfig[],
  sessionMeta: AgentDefinition['sessionMeta'],
  start: SessionStart
): Promise<string> {
  const { agentCapabilities } = await initialize(agent)
  const params: NewSessionRequest = { cwd, mcpServers: mcpServers.map(toHttpServer), ...(sessionMeta && { _meta: sessionMeta }) }
  if (start.type === 'new') {
    return (await agent.request(methods.agent.session.new, params)).sessionId
  }
  if (!agentCapabilities?.sessionCapabilities?.resume) {
    throw new Error('it cannot resume a session')
  }
  // `configOptions` of session/resume is unstable in ACP, so the stable request type leaves it out. The adapter
  // resets the model and the effort at a resume unless the request carries them.
  const request: ResumeSessionRequest & { configOptions?: readonly ConfigOptionValue[] } = {
    ...params,
    sessionId: start.sessionId,
    ...(start.configOptions.length > 0 && { configOptions: start.configOptions })
  }
  await agent.request(methods.agent.session.resume, request)
  return start.sessionId
}

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  const timer = new AbortController()
  const timeout = sleep(ms, undefined, { signal: timer.signal }).then(() => {
    throw new Error(`the start took longer than ${ms} ms`)
  })
  try {
    return await Promise.race([work, timeout])
  } finally {
    timer.abort()
  }
}

export interface AgentSessionOptions {
  readonly agent: AgentDefinition
  readonly cwd: string
  readonly mcpServers: readonly McpServerConfig[]
  readonly env: NodeJS.ProcessEnv
  readonly log: Logger
  readonly startTimeoutMs?: number
}

/** Starts an agent process with a new session. */
export function startAgentSession(options: AgentSessionOptions): Promise<AgentSession> {
  return launch(options, { type: 'new' })
}

/**
 * Starts an agent process that continues the session of an earlier process, with the MCP servers of this call.
 * `configOptions` sets values such as the model and the effort again.
 */
export function resumeAgentSession(
  options: AgentSessionOptions & { readonly sessionId: string; readonly configOptions?: readonly ConfigOptionValue[] }
): Promise<AgentSession> {
  return launch(options, { type: 'resume', sessionId: options.sessionId, configOptions: options.configOptions ?? [] })
}

async function launch(options: AgentSessionOptions, start: SessionStart): Promise<AgentSession> {
  const { agent, cwd, mcpServers, env, log, startTimeoutMs = DEFAULT_START_TIMEOUT_MS } = options
  const redact = createRedactor(mcpServers)

  const startError = (reason: string, stderr = '') => {
    const message = redact(`could not start agent ${agent.id}: ${reason}`)
    log.warn(stderr ? `${message}; stderr: ${stderr}` : message)
    return new AgentStartError(message)
  }

  const agentProcess = await startAgentProcess({
    command: agent.command,
    args: agent.args,
    cwd,
    env: { ...env, ...agent.env },
    redact
  }).catch((error: unknown) => {
    throw startError(describeError(error))
  })
  const { pid, stdin, stdout, exited, terminate, exitsSoon } = agentProcess

  let sessionId: string | undefined
  let onUpdate: ((update: AgentUpdate) => void) | undefined
  let closing: Promise<void> | undefined
  let connectionFailure: string | undefined

  const failConnection = (reason: string) => {
    if (!closing && !connectionFailure) {
      connectionFailure = redact(reason)
      log.warn(`the connection to agent ${agent.id} failed: ${connectionFailure}`)
    }
    void terminate()
  }
  const failConnectionUnlessItExits = async (reason: string) => {
    if (!(await exitsSoon())) {
      failConnection(reason)
    }
  }

  const connection = client({ name: 'agent-runner' })
    .onNotification(methods.client.session.update, ({ params }) => {
      const update = toAgentUpdate(params.update)
      if (!update || params.sessionId !== sessionId) {
        return
      }
      void (async () => onUpdate?.(update))().catch((error: unknown) => {
        log.warn(redact(`the update handler of agent ${agent.id} failed: ${describeError(error)}`))
      })
    })
    .onRequest(methods.client.session.requestPermission, ({ params }) => {
      log.info(`refused a permission request of agent ${agent.id} (${params.toolCall.kind ?? 'unknown kind'})`)
      return { outcome: refuse(params.options) }
    })
    .connect(streamOf(agentProcess))

  stdin.on('error', (error) => failConnectionUnlessItExits(describeError(error)))
  void connection.closed.then(() =>
    stdout.errored
      ? failConnection(describeError(stdout.errored))
      : failConnectionUnlessItExits('the agent closed its stdout')
  )

  const close = () =>
    (closing ??= (async () => {
      stdin.end()
      await terminate()
      await exited
    })())

  try {
    sessionId = await withTimeout(openSession(connection, cwd, mcpServers, agent.sessionMeta, start), startTimeoutMs)
  } catch (error) {
    const disconnected = connection.signal.aborted
    if (!disconnected) {
      await close()
    }
    const exit = await exited
    throw startError(disconnected ? `the process ${describeExit(exit, connectionFailure)}` : describeError(error), exit.stderr)
  }

  const openedId = sessionId
  log.info(`${start.type === 'new' ? 'started' : 'resumed'} agent ${agent.id} (pid ${pid})`)
  void exited.then((exit) => {
    if (closing) {
      log.info(`closed agent ${agent.id}`)
    } else {
      log.warn(`agent ${agent.id} ${describeExit(exit)}${exit.stderr ? `; stderr: ${exit.stderr}` : ''}`)
    }
  })

  return {
    sessionId: openedId,
    exited,
    close,
    async cancel() {
      if (onUpdate && sessionId) {
        await connection.agent.notify(methods.agent.session.cancel, { sessionId }).catch(() => {})
      }
    },
    async prompt(text, handler) {
      if (onUpdate) {
        throw new Error('the agent already runs a prompt')
      }
      if (closing || connection.signal.aborted) {
        throw new AgentExitedError(await exited, connectionFailure)
      }
      onUpdate = handler
      try {
        const { stopReason } = await connection.agent.request(methods.agent.session.prompt, {
          sessionId,
          prompt: [{ type: 'text', text }]
        })
        if (!closing) {
          return { stopReason }
        }
      } catch (error) {
        if (!closing && !connection.signal.aborted) {
          throw new Error(redact(describeError(error)))
        }
      } finally {
        onUpdate = undefined
      }
      throw new AgentExitedError(await exited, connectionFailure)
    }
  }
}
