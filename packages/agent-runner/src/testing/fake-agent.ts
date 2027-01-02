import {
  agent,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type AgentContext,
  type McpServer,
  type PermissionOption,
  type SessionConfigOption
} from '@agentclientprotocol/sdk'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { randomUUID } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { Readable, Writable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { appendFakeAgentLog, readFakeAgentLog, type InitialConfigOption } from './log.ts'
import { parseFakeAgentScript, type Turn, type TurnStep } from './script.ts'

type RunningTurn = { abort: AbortController; played: Promise<void> }
type Session = { fingerprint: string; mcpServers: McpServer[]; configOptions: SessionConfigOption[]; turn?: RunningTurn }

const PERMISSION_OPTIONS: PermissionOption[] = [
  { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'allow_always', name: 'Always allow', kind: 'allow_always' },
  { optionId: 'reject_once', name: 'Reject once', kind: 'reject_once' },
  { optionId: 'reject_always', name: 'Always reject', kind: 'reject_always' }
]

const CHUNK_LENGTH = 4

function requiredEnv(name: string): string {
  const value = process.env[name]
  if (!value) {
    throw new Error(`${name} is not set`)
  }
  return value
}

const scriptPath = requiredEnv('FAKE_AGENT_SCRIPT')
const logPath = requiredEnv('FAKE_AGENT_LOG')
const script = parseFakeAgentScript(JSON.parse(readFileSync(scriptPath, 'utf8')))
appendFileSync(logPath, '')

const sessions = new Map<string, Session>()
let nextTurn = 0
let nextToolCallId = 1

// The options as Claude Agent ACP 0.118.0 builds them, in its order: model, effort, then the others, such as
// ultracode and mode (dist/session-config-options.js:86-93). The model option: dist/session-model.js:278-291. The
// effort option, whose list starts with a "Default" entry: dist/session-effort.js:139-160.
function scriptedConfigOptions(): SessionConfigOption[] {
  const { model, effort, others = [] } = script.configOptions ?? {}
  return [
    ...(model
      ? [{ id: 'model', name: 'Model', description: 'AI model to use', category: 'model', type: 'select' as const, ...model }]
      : []),
    ...(effort
      ? [
          {
            id: 'effort',
            name: 'Effort',
            description: 'Available effort levels for this model',
            category: 'thought_level',
            type: 'select' as const,
            ...effort
          }
        ]
      : []),
    ...others.map((option) => ({ type: 'select' as const, ...option }))
  ]
}

// The two refusals of Claude Agent ACP 0.118.0: dist/v1/acp-agent.js:6400-6403 and dist/session-config-options.js:211-213.
function setConfigValue(session: Session, configId: string, value: unknown): string {
  const option = session.configOptions.find((candidate) => candidate.id === configId)
  if (!option || option.type !== 'select') {
    throw RequestError.invalidParams(undefined, `Unknown config option: ${configId}`)
  }
  const choice = option.options.find((candidate) => 'value' in candidate && candidate.value === value)
  if (!choice || !('value' in choice)) {
    throw RequestError.invalidParams(undefined, `Invalid value for config option ${configId}: ${String(value)}`)
  }
  option.currentValue = choice.value
  return choice.value
}

// `configOptions` of session/resume is unstable in ACP, and the SDK drops it from the params of the handler. So the
// fake agent parses the params itself. Claude Agent ACP 0.118.0 reads it (dist/v1/acp-agent.js:940-947), sets each
// entry as session/set_config_option does, and skips an entry that it refuses (dist/initial-config-options.js:41-51).
const resumeRequest = z.object({
  sessionId: z.string(),
  cwd: z.string(),
  mcpServers: z.array(z.custom<McpServer>()).default([]),
  configOptions: z.array(z.object({ configId: z.string(), value: z.union([z.string(), z.boolean()]) })).optional(),
  _meta: z.record(z.string(), z.unknown()).nullish()
})

function applyInitialConfigOptions(
  session: Session,
  entries: z.infer<typeof resumeRequest>['configOptions']
): InitialConfigOption[] | undefined {
  const applied = (entries ?? []).flatMap(({ configId, value }) => {
    try {
      return [{ configId, value: setConfigValue(session, configId, value) }]
    } catch {
      return []
    }
  })
  return applied.length > 0 ? applied : undefined
}

function configOptionsResponse(session: Session): { configOptions?: SessionConfigOption[] } {
  return session.configOptions.length > 0 ? { configOptions: session.configOptions } : {}
}

function loggedServers(mcpServers: McpServer[]): { name: string; url?: string }[] {
  return mcpServers.map((server) => ({ name: server.name, url: 'url' in server ? server.url : undefined }))
}

// A JSON value with the keys of each object sorted, as dist/v1/session-fingerprint.js:94-108 builds it.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonical)
  }
  if (value === null || typeof value !== 'object') {
    return value
  }
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical((value as Record<string, unknown>)[key])])
  )
}

// Claude Agent ACP 0.118.0 keeps a held session for a resume with the same fingerprint: the cwd, the MCP servers
// sorted by name, and the session options in `_meta` (dist/v1/session-fingerprint.js:116-131). The fake agent
// compares all of `_meta`.
function fingerprintOf(params: { cwd: string; mcpServers: McpServer[]; _meta?: Record<string, unknown> | null }): string {
  const mcpServers = [...params.mcpServers].sort((a, b) => a.name.localeCompare(b.name))
  return JSON.stringify(canonical({ cwd: params.cwd, mcpServers, meta: params._meta ?? null }))
}

// Claude Code stores the conversation of a session at its first prompt (dist/v1/acp-agent.js:1836-1837). The log of
// the fake agent stands in for the stored conversations.
async function hasStoredConversation(sessionId: string): Promise<boolean> {
  return (await readFakeAgentLog(logPath)).some((entry) => entry.type === 'prompt' && entry.sessionId === sessionId)
}

// A resume that replaces the query of a held session cancels its turn, and answers after the prompt of that turn got
// its answer (dist/v1/acp-agent.js:6256-6275).
async function cancelTurn(session: Session): Promise<void> {
  if (!session.turn) {
    return
  }
  session.turn.abort.abort()
  await Promise.allSettled([session.turn.played])
}

function sessionFor(sessionId: string): Session {
  const session = sessions.get(sessionId)
  if (!session) {
    throw RequestError.sessionNotFound(sessionId)
  }
  return session
}

function chunks(text: string): string[] {
  const chars = Array.from(text)
  const result: string[] = []
  for (let i = 0; i < chars.length; i += CHUNK_LENGTH) {
    result.push(chars.slice(i, i + CHUNK_LENGTH).join(''))
  }
  return result
}

function transportFor(server: McpServer): StreamableHTTPClientTransport | StdioClientTransport {
  if (!('type' in server)) {
    const env = Object.fromEntries(server.env.map((variable) => [variable.name, variable.value]))
    return new StdioClientTransport({
      command: server.command,
      args: server.args,
      env: { ...getDefaultEnvironment(), ...env }
    })
  }
  if (server.type === 'http') {
    const headers = Object.fromEntries(server.headers.map((header) => [header.name, header.value]))
    return new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers } })
  }
  throw new Error(`MCP transport ${server.type} is not supported`)
}

async function callTool(session: Session, step: Extract<TurnStep, { type: 'callTool' }>): Promise<unknown> {
  const server = session.mcpServers.find((candidate) => candidate.name === step.server)
  if (!server) {
    throw new Error(`session/new did not pass an MCP server named ${step.server}`)
  }
  const client = new Client({ name: 'fake-agent', version: '0.0.0' })
  await client.connect(transportFor(server))
  try {
    // A real agent reads the tool list of a server before it calls a tool.
    await client.listTools()
    return await client.callTool({ name: step.tool, arguments: step.arguments })
  } finally {
    await client.close()
  }
}

async function streamText(
  client: AgentContext,
  sessionId: string,
  sessionUpdate: 'agent_message_chunk' | 'agent_thought_chunk',
  text: string
): Promise<void> {
  for (const chunk of chunks(text)) {
    await client.notify(methods.client.session.update, {
      sessionId,
      update: { sessionUpdate, content: { type: 'text', text: chunk } }
    })
  }
}

// During a turn, Claude Agent ACP 0.118.0 sends a report with no cost each time the token count of the model response
// changes (dist/v1/acp-agent.js:5042-5083). At the result of a turn, before the answer to the prompt, it sends one
// with the cost (dist/v1/acp-agent.js:4640-4657).
async function reportUsage(
  client: AgentContext,
  sessionId: string,
  usage: { used: number; size: number; costUsd?: number }
): Promise<void> {
  await client.notify(methods.client.session.update, {
    sessionId,
    update: {
      sessionUpdate: 'usage_update',
      used: usage.used,
      size: usage.size,
      ...(usage.costUsd !== undefined && { cost: { amount: usage.costUsd, currency: 'USD' } })
    }
  })
}

async function runStep(
  client: AgentContext,
  sessionId: string,
  session: Session,
  step: TurnStep,
  signal: AbortSignal
): Promise<void> {
  switch (step.type) {
    case 'say':
      return streamText(client, sessionId, 'agent_message_chunk', step.text)
    case 'think':
      return streamText(client, sessionId, 'agent_thought_chunk', step.text)
    case 'wait':
      return sleep(step.ms, undefined, { signal }).catch(() => {})
    case 'exit':
      process.exit(step.code)
    case 'usage':
      return reportUsage(client, sessionId, { used: step.used, size: step.size })
    case 'callTool': {
      const call = { type: 'callTool', sessionId, server: step.server, tool: step.tool, arguments: step.arguments } as const
      try {
        appendFakeAgentLog(logPath, { ...call, result: await callTool(session, step) })
      } catch (error) {
        appendFakeAgentLog(logPath, { ...call, error: error instanceof Error ? error.message : String(error) })
      }
      return
    }
    case 'requestPermission': {
      const toolCallId = `call-${nextToolCallId++}`
      const { outcome } = await client.request(methods.client.session.requestPermission, {
        sessionId,
        toolCall: { toolCallId, title: step.title, kind: step.kind, rawInput: step.rawInput, status: 'pending' },
        options: PERMISSION_OPTIONS
      })
      appendFakeAgentLog(logPath, { type: 'requestPermission', sessionId, toolCallId, title: step.title, outcome })
      return
    }
  }
}

async function playTurn(
  client: AgentContext,
  sessionId: string,
  session: Session,
  turn: Turn,
  signal: AbortSignal
): Promise<void> {
  for (const step of turn.steps) {
    if (signal.aborted) {
      break
    }
    await runStep(client, sessionId, session, step, signal)
  }
  if (turn.usage) {
    await reportUsage(client, sessionId, turn.usage)
  }
}

agent({ name: 'fake-agent' })
  .onRequest(methods.agent.initialize, ({ params }) => {
    appendFakeAgentLog(logPath, {
      type: 'initialize',
      pid: process.pid,
      clientCapabilities: params.clientCapabilities
    })
    return {
      protocolVersion: PROTOCOL_VERSION,
      // Claude Agent ACP 0.118.0 declares `resume` among its session capabilities (dist/v1/acp-agent.js:544-552).
      agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { resume: {} } }
    }
  })
  .onRequest(methods.agent.session.new, ({ params }) => {
    const sessionId = randomUUID()
    const session = { fingerprint: fingerprintOf(params), mcpServers: params.mcpServers, configOptions: scriptedConfigOptions() }
    sessions.set(sessionId, session)
    appendFakeAgentLog(logPath, {
      type: 'newSession',
      sessionId,
      cwd: params.cwd,
      mcpServers: loggedServers(params.mcpServers),
      meta: params._meta
    })
    // Claude Agent ACP 0.118.0 answers with the session id, the modes and the config options
    // (dist/v1/acp-agent.js:8934-8938). The fake agent has no modes.
    return { sessionId, ...configOptionsResponse(session) }
  })
  .onRequest(methods.agent.session.resume, resumeRequest, async ({ params }) => {
    const fingerprint = fingerprintOf(params)
    let session = sessions.get(params.sessionId)
    // With the same fingerprint, the adapter keeps the held session with its query, its turn and its config options
    // (dist/v1/acp-agent.js:8120-8125).
    if (session?.fingerprint !== fingerprint) {
      if (session) {
        // With another fingerprint, it replaces the query of the held session (dist/v1/acp-agent.js:8127-8129). A held
        // session that never got a prompt starts fresh with its id (dist/v1/acp-agent.js:1841-1857).
        await cancelTurn(session)
      } else if (!(await hasStoredConversation(params.sessionId))) {
        // A session that the process does not hold needs a stored conversation (dist/v1/acp-agent.js:8143-8148,
        // 8674-8682).
        throw RequestError.sessionNotFound(params.sessionId)
      }
      // The new query has the default model and effort (dist/v1/acp-agent.js:8146-8148, 8811). The fake agent also
      // resets the other options, though the adapter keeps the mode of a held session (dist/v1/acp-agent.js:8108-8109).
      session = { fingerprint, mcpServers: params.mcpServers, configOptions: scriptedConfigOptions() }
      sessions.set(params.sessionId, session)
    }
    // The `configOptions` of the request apply after that in both cases (dist/v1/acp-agent.js:941-947).
    appendFakeAgentLog(logPath, {
      type: 'resumeSession',
      sessionId: params.sessionId,
      cwd: params.cwd,
      mcpServers: loggedServers(params.mcpServers),
      meta: params._meta,
      configOptions: applyInitialConfigOptions(session, params.configOptions)
    })
    // The answer holds the modes and the config options (dist/v1/acp-agent.js:8156-8160). The fake agent has no modes.
    return configOptionsResponse(session)
  })
  .onRequest(methods.agent.session.setConfigOption, ({ params }) => {
    const session = sessionFor(params.sessionId)
    const value = setConfigValue(session, params.configId, params.value)
    appendFakeAgentLog(logPath, { type: 'setConfigOption', sessionId: params.sessionId, configId: params.configId, value })
    // The answer holds every option of the session (dist/v1/acp-agent.js:6428).
    return { configOptions: session.configOptions }
  })
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    const session = sessionFor(params.sessionId)
    appendFakeAgentLog(logPath, { type: 'prompt', sessionId: params.sessionId, prompt: params.prompt })
    const turn = script.turns[nextTurn++]
    if (!turn) {
      throw RequestError.internalError(undefined, 'the script has no turn left')
    }
    const abort = new AbortController()
    const played = playTurn(client, params.sessionId, session, turn, abort.signal)
    session.turn = { abort, played }
    try {
      await played
    } finally {
      session.turn = undefined
    }
    return { stopReason: abort.signal.aborted ? 'cancelled' : 'end_turn' }
  })
  .onNotification(methods.agent.session.cancel, ({ params }) => {
    appendFakeAgentLog(logPath, { type: 'cancel', sessionId: params.sessionId })
    sessions.get(params.sessionId)?.turn?.abort.abort()
  })
  .connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)))
