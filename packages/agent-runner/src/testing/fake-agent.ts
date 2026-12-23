import {
  agent,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type AgentContext,
  type McpServer,
  type PermissionOption
} from '@agentclientprotocol/sdk'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { appendFileSync, readFileSync } from 'node:fs'
import { Readable, Writable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { appendFakeAgentLog } from './log.ts'
import { parseFakeAgentScript, type TurnStep } from './script.ts'

type Session = { mcpServers: McpServer[]; activeTurn?: AbortController }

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
const turns = parseFakeAgentScript(JSON.parse(readFileSync(scriptPath, 'utf8')))
appendFileSync(logPath, '')

const sessions = new Map<string, Session>()
let nextTurn = 0
let nextSessionId = 1
let nextToolCallId = 1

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

agent({ name: 'fake-agent' })
  .onRequest(methods.agent.initialize, ({ params }) => {
    appendFakeAgentLog(logPath, {
      type: 'initialize',
      pid: process.pid,
      clientCapabilities: params.clientCapabilities
    })
    return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: { mcpCapabilities: { http: true } } }
  })
  .onRequest(methods.agent.session.new, ({ params }) => {
    const sessionId = `session-${nextSessionId++}`
    sessions.set(sessionId, { mcpServers: params.mcpServers })
    appendFakeAgentLog(logPath, {
      type: 'newSession',
      sessionId,
      cwd: params.cwd,
      mcpServers: params.mcpServers.map((server) => ({
        name: server.name,
        url: 'url' in server ? server.url : undefined
      })),
      meta: params._meta
    })
    return { sessionId }
  })
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    const session = sessionFor(params.sessionId)
    appendFakeAgentLog(logPath, { type: 'prompt', sessionId: params.sessionId, prompt: params.prompt })
    const turn = turns[nextTurn++]
    if (!turn) {
      throw RequestError.internalError(undefined, 'the script has no turn left')
    }
    const activeTurn = new AbortController()
    session.activeTurn = activeTurn
    try {
      for (const step of turn) {
        if (activeTurn.signal.aborted) {
          break
        }
        await runStep(client, params.sessionId, session, step, activeTurn.signal)
      }
    } finally {
      session.activeTurn = undefined
    }
    return { stopReason: activeTurn.signal.aborted ? 'cancelled' : 'end_turn' }
  })
  .onNotification(methods.agent.session.cancel, ({ params }) => {
    appendFakeAgentLog(logPath, { type: 'cancel', sessionId: params.sessionId })
    sessions.get(params.sessionId)?.activeTurn?.abort()
  })
  .connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)))
