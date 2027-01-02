import { toNodeHandler } from '@modelcontextprotocol/node'
import { createMcpHandler } from '@modelcontextprotocol/server'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AgentExitedError,
  AgentStartError,
  resumeAgentSession,
  startAgentSession,
  type AgentDefinition,
  type AgentSession,
  type AgentUpdate,
  type McpServerConfig
} from './index.ts'
import { createEchoServer } from './testing/echo-mcp-server.ts'
import { fakeAgentCommand, readFakeAgentLog, type FakeAgentLogEntry, type FakeAgentScript } from './testing/index.ts'

vi.setConfig({ testTimeout: 30_000 })

const TOKEN = 'test-token-value'

let dir: string
let httpServer: Server
let logLines: string[]
let sessions: AgentSession[]

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'agent-session-'))
  logLines = []
  sessions = []
  const handler = toNodeHandler(createMcpHandler(() => createEchoServer('gateway')))
  httpServer = createServer((request, response) => {
    if (request.headers.authorization !== `Bearer ${TOKEN}`) {
      response.writeHead(401).end()
      return
    }
    void handler(request, response)
  })
  httpServer.listen(0, '127.0.0.1')
  await once(httpServer, 'listening')
})

afterEach(async () => {
  await Promise.all(sessions.map((session) => session.close()))
  httpServer.close()
  await rm(dir, { recursive: true, force: true })
  expect(logLines.join('\n')).not.toContain(TOKEN)
})

function gateway(headers: McpServerConfig['headers'] = []): McpServerConfig {
  const { port } = httpServer.address() as AddressInfo
  return {
    name: 'gateway',
    url: `http://127.0.0.1:${port}/mcp`,
    headers: [{ name: 'Authorization', value: `Bearer ${TOKEN}` }, ...headers]
  }
}

async function start(
  agent: AgentDefinition,
  { startTimeoutMs, headers }: { startTimeoutMs?: number; headers?: McpServerConfig['headers'] } = {}
): Promise<AgentSession> {
  const session = await startAgentSession({
    agent,
    cwd: dir,
    mcpServers: [gateway(headers)],
    env: process.env,
    log: { info: (message) => logLines.push(message), warn: (message) => logLines.push(message) },
    startTimeoutMs
  })
  sessions.push(session)
  return session
}

async function startFakeAgent(steps: FakeAgentScript['steps'], sessionMeta?: Record<string, unknown>): Promise<AgentSession> {
  const scriptPath = join(dir, 'script.json')
  await writeFile(scriptPath, JSON.stringify({ steps } satisfies FakeAgentScript))
  return start({ id: 'fake', ...fakeAgentCommand({ scriptPath, logPath: join(dir, 'log.jsonl') }), sessionMeta })
}

async function emptyScript(): Promise<string> {
  const scriptPath = join(dir, 'script.json')
  await writeFile(scriptPath, JSON.stringify({ steps: [] } satisfies FakeAgentScript))
  return scriptPath
}

async function logEntries<Type extends FakeAgentLogEntry['type']>(type: Type) {
  const entries = await readFakeAgentLog(join(dir, 'log.jsonl'))
  return entries.filter((entry): entry is Extract<FakeAgentLogEntry, { type: Type }> => entry.type === type)
}

async function logEntry<Type extends FakeAgentLogEntry['type']>(type: Type) {
  return (await logEntries(type))[0]
}

const RAW_AGENT = `
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')
const handlers = {
  initialize: ({ id }) =>
    send({ id, result: { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } } }),
  'session/new': ({ id }) => send({ id, result: { sessionId: 'raw' } })
}
require('node:readline')
  .createInterface({ input: process.stdin })
  .on('line', (line) => {
    const message = JSON.parse(line)
    handlers[message.method ?? 'response']?.(message)
  })
`

function rawAgent(source: string): AgentDefinition {
  return { id: 'raw', command: process.execPath, args: ['-e', RAW_AGENT + source], env: {} }
}

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => expect.unreachable('the promise must reject'),
    (error: unknown) => error
  )
}

const ignore = () => {}

describe('prompt', () => {
  it('streams the reply and the reasoning of each turn to the handler of that turn', async () => {
    const session = await startFakeAgent([
      { type: 'think', text: 'Let me think.' },
      { type: 'say', text: 'Hello from the fake agent.' },
      { type: 'end' },
      { type: 'say', text: 'Second turn.' },
      { type: 'end' }
    ])
    const first: AgentUpdate[] = []
    const second: AgentUpdate[] = []
    const textOf = (updates: AgentUpdate[], type: AgentUpdate['type']) =>
      updates.filter((update) => update.type === type).map((update) => update.text)

    expect(await session.prompt('one', (update) => first.push(update))).toEqual({ stopReason: 'end_turn' })
    expect(await session.prompt('two', (update) => second.push(update))).toEqual({ stopReason: 'end_turn' })

    expect(textOf(first, 'message').length).toBeGreaterThan(1)
    expect(textOf(first, 'message').join('')).toBe('Hello from the fake agent.')
    expect(textOf(first, 'thought').join('')).toBe('Let me think.')
    expect(first[0]?.type).toBe('thought')
    expect(textOf(second, 'message').join('')).toBe('Second turn.')
    expect(await logEntry('prompt')).toMatchObject({ prompt: [{ type: 'text', text: 'one' }] })
  })

  it('lets the agent call a tool of an HTTP MCP server that requires a header', async () => {
    const session = await startFakeAgent([
      { type: 'callTool', server: 'gateway', tool: 'echo', arguments: { text: 'hi' } },
      { type: 'end' }
    ])
    await session.prompt('call it', ignore)
    expect(await logEntry('callTool')).toMatchObject({
      result: { content: [{ type: 'text', text: 'gateway echo: hi' }] }
    })
  })

  it('rejects a second prompt while one runs', async () => {
    const session = await startFakeAgent([{ type: 'wait', ms: 30_000 }, { type: 'end' }])
    const running = session.prompt('one', ignore)
    const error = await failure(session.prompt('two', ignore))
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(AgentExitedError)
    await session.cancel()
    expect(await running).toEqual({ stopReason: 'cancelled' })
  })

  it('rejects with the message of the agent when the agent answers with an error', async () => {
    const session = await start(
      rawAgent(`handlers['session/prompt'] = ({ id }) =>
        send({ id, error: { code: -32603, message: 'Internal error', data: { details: 'bad ${TOKEN}' } } })`)
    )
    const error = await failure(session.prompt('one', ignore))
    expect(error).toMatchObject({ message: 'Internal error: bad [redacted]' })
    expect(error).not.toBeInstanceOf(AgentExitedError)
  })

  it('finishes the turn when the update handler throws', async () => {
    const session = await startFakeAgent([{ type: 'say', text: 'hello' }, { type: 'end' }])
    const broken = () => {
      throw new Error('broken handler')
    }
    expect(await session.prompt('one', broken)).toEqual({ stopReason: 'end_turn' })
    expect(logLines.join('\n')).toContain('broken handler')
  })

  it('logs the failure of an async update handler', async () => {
    const session = await startFakeAgent([{ type: 'say', text: 'hey' }, { type: 'end' }])
    const broken = async () => {
      throw new Error(`broken ${TOKEN}`)
    }
    expect(await session.prompt('one', broken)).toEqual({ stopReason: 'end_turn' })
    await vi.waitFor(() => expect(logLines.join('\n')).toContain('broken [redacted]'))
  })
})

describe('session/new and initialize', () => {
  it('passes the working directory, the MCP servers and the session metadata', async () => {
    await startFakeAgent([], { vendor: { tools: [] } })
    expect(await logEntry('newSession')).toMatchObject({
      cwd: dir,
      mcpServers: [{ name: 'gateway', url: gateway().url }],
      meta: { vendor: { tools: [] } }
    })
  })

  it('declares no file system and no terminal capability', async () => {
    await startFakeAgent([])
    const entry = await logEntry('initialize')
    expect(entry?.clientCapabilities).toMatchObject({
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false
    })
  })
})

describe('session/request_permission', () => {
  it('selects the reject option', async () => {
    const session = await startFakeAgent([
      { type: 'requestPermission', title: 'Bash: ls', kind: 'execute' },
      { type: 'end' }
    ])
    await session.prompt('ask', ignore)
    expect(await logEntry('requestPermission')).toMatchObject({
      outcome: { outcome: 'selected', optionId: 'reject_once' }
    })
  })

  it.each([
    [['allow_once', 'reject_always'], { outcome: 'selected', optionId: 'id-reject_always' }],
    [['allow_once', 'allow_always'], { outcome: 'cancelled' }],
    [[], { outcome: 'cancelled' }]
  ])('never selects an allow option when the options are %j', async (kinds, outcome) => {
    const options = kinds.map((kind) => ({ optionId: `id-${kind}`, name: kind, kind }))
    const session = await start(
      rawAgent(`
        let promptId
        handlers['session/prompt'] = ({ id }) => {
          promptId = id
          send({
            id: 'permission',
            method: 'session/request_permission',
            params: { sessionId: 'raw', toolCall: { toolCallId: 'call' }, options: ${JSON.stringify(options)} }
          })
        }
        handlers.response = ({ result }) => {
          const content = { type: 'text', text: JSON.stringify(result.outcome) }
          const update = { sessionUpdate: 'agent_message_chunk', content }
          send({ method: 'session/update', params: { sessionId: 'raw', update } })
          send({ id: promptId, result: { stopReason: 'end_turn' } })
        }
      `)
    )
    const updates: AgentUpdate[] = []
    await session.prompt('ask', (update) => updates.push(update))
    expect(JSON.parse(updates[0]?.text ?? '')).toEqual(outcome)
  })
})

describe('cancel', () => {
  it('ends the running prompt with the stop reason cancelled', async () => {
    const session = await startFakeAgent([
      { type: 'say', text: 'a' },
      { type: 'wait', ms: 30_000 },
      { type: 'say', text: 'never' },
      { type: 'end' }
    ])
    const updates: AgentUpdate[] = []
    const result = session.prompt('wait', (update) => {
      updates.push(update)
      void session.cancel()
    })
    expect(await result).toEqual({ stopReason: 'cancelled' })
    expect(updates).toEqual([{ type: 'message', text: 'a' }])
    expect(await logEntries('cancel')).toHaveLength(1)
  })

  it('sends nothing to the agent when no prompt runs', async () => {
    const session = await startFakeAgent([{ type: 'end' }, { type: 'end' }])
    await session.cancel()
    expect(await session.prompt('one', ignore)).toEqual({ stopReason: 'end_turn' })
    await session.cancel()
    expect(await session.prompt('two', ignore)).toEqual({ stopReason: 'end_turn' })
    expect(await logEntries('prompt')).toHaveLength(2)
    expect(await logEntries('cancel')).toEqual([])
  })
})

describe('unexpected exit', () => {
  it('rejects the running prompt and each later prompt with the exit', async () => {
    const session = await startFakeAgent([{ type: 'say', text: 'last words' }, { type: 'exit', code: 7 }, { type: 'end' }])
    const updates: AgentUpdate[] = []
    const error = await failure(session.prompt('one', (update) => updates.push(update)))
    expect(error).toBeInstanceOf(AgentExitedError)
    expect(error).toMatchObject({ exit: { code: 7, signal: null } })
    expect(updates.map((update) => update.text).join('')).toBe('last words')
    expect(await session.exited).toMatchObject({ code: 7, signal: null })
    expect(await failure(session.prompt('two', ignore))).toBeInstanceOf(AgentExitedError)
    await session.cancel()
    await session.close()
  })

  it('keeps the last 4 KiB of stderr and removes header values from it', async () => {
    const session = await start(
      rawAgent(`handlers['session/prompt'] = () => {
        const text = 'first ' + 'x'.repeat(8192) + ' Bearer ${TOKEN} last'
        process.stderr.write(text, () => process.exit(1))
      }`)
    )
    await failure(session.prompt('one', ignore))
    const { stderr } = await session.exited
    expect(Buffer.byteLength(stderr)).toBe(4096)
    expect(stderr).toMatch(/x \[redacted\] last$/)
  })

  it('stops the processes that the agent leaves behind', async () => {
    const pidPath = join(dir, 'pid')
    const session = await start(
      rawAgent(`handlers['session/prompt'] = () => {
        const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
          stdio: 'ignore'
        })
        child.once('spawn', () => {
          require('node:fs').writeFileSync(${JSON.stringify(pidPath)}, String(child.pid))
          process.exit(5)
        })
      }`)
    )
    expect(await failure(session.prompt('one', ignore))).toMatchObject({ exit: { code: 5 } })
    const pid = Number(await readFile(pidPath, 'utf8'))
    await vi.waitFor(() => expect(isRunning(pid)).toBe(false), 5_000)
  })

  it('rejects the prompt when a process outside the group still holds stdout', async () => {
    const session = await start(
      rawAgent(`handlers['session/prompt'] = () => {
        const child = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], {
          detached: true,
          stdio: ['ignore', 'inherit', 'ignore']
        })
        child.once('spawn', () => process.exit(6))
      }`)
    )
    const error = await failure(session.prompt('one', ignore))
    expect(error).toMatchObject({ message: 'the agent process exited with code 6' })
  })

  it('stops an agent that closes its stdout', async () => {
    const session = await start(
      rawAgent(`
        setInterval(() => {}, 1000)
        handlers['session/prompt'] = () => require('node:fs').closeSync(1)
      `)
    )
    const error = await failure(session.prompt('one', ignore))
    expect(error).toBeInstanceOf(AgentExitedError)
    expect(error).toMatchObject({ message: expect.stringContaining('the agent closed its stdout') })
    expect(await session.exited).toMatchObject({ signal: 'SIGTERM' })
  })

  it('names the reason when a message is over the size limit', async () => {
    const session = await start(
      rawAgent(`
        process.stdout.on('error', () => {})
        handlers['session/prompt'] = () => process.stdout.write('x'.repeat(34 * 1024 * 1024))
      `)
    )
    const error = await failure(session.prompt('one', ignore))
    expect(error).toBeInstanceOf(AgentExitedError)
    expect(error).toMatchObject({ message: expect.stringContaining('byte limit') })
    expect(logLines).toContainEqual(expect.stringMatching(/connection to agent raw failed: .*byte limit/))
  })

  it('stops an agent that closes its stdin', async () => {
    const session = await start(
      rawAgent(`handlers['session/new'] = ({ id }) => {
        process.stdin.destroy()
        require('node:fs').closeSync(0)
        setInterval(() => {}, 1000)
        setTimeout(() => send({ id, result: { sessionId: 'raw' } }), 50)
      }`)
    )
    const error = await failure(session.prompt('one', ignore))
    expect(error).toBeInstanceOf(AgentExitedError)
    expect(error).toMatchObject({ message: expect.stringContaining('EPIPE') })
  })
})

describe('startAgentSession', () => {
  it('rejects when the command does not exist', async () => {
    const error = await failure(start({ id: 'missing', command: join(dir, 'missing'), args: [], env: {} }))
    expect(error).toBeInstanceOf(AgentStartError)
    expect(error).toMatchObject({ message: expect.stringContaining('ENOENT') })
  })

  it('rejects when the process exits before the session is ready', async () => {
    const error = await failure(
      start({ id: 'gone', command: process.execPath, args: ['-e', 'process.exit(3)'], env: {} })
    )
    expect(error).toBeInstanceOf(AgentStartError)
    expect(error).toMatchObject({ message: expect.stringContaining('code 3') })
  })

  it('rejects when the agent does not support MCP servers over HTTP', async () => {
    const error = await failure(
      start(rawAgent(`handlers.initialize = ({ id }) => send({ id, result: { protocolVersion: 1 } })`))
    )
    expect(error).toBeInstanceOf(AgentStartError)
    expect(error).toMatchObject({ message: expect.stringContaining('HTTP') })
  })

  it('stops the process and rejects when the start takes too long', async () => {
    const pidPath = join(dir, 'pid')
    const agent = rawAgent(`
      require('node:fs').writeFileSync(${JSON.stringify(pidPath)}, String(process.pid))
      handlers['session/new'] = () => {}
    `)
    const error = await failure(start(agent, { startTimeoutMs: 2_000 }))
    expect(error).toBeInstanceOf(AgentStartError)
    expect(error).toMatchObject({ message: expect.stringContaining('2000 ms') })
    expect(isRunning(Number(await readFile(pidPath, 'utf8')))).toBe(false)
  })

  it('removes header values from an error that the agent sends', async () => {
    const error = await failure(
      start(
        rawAgent(`handlers['session/new'] = ({ id, params }) =>
          send({ id, error: { code: -32602, message: 'bad ' + JSON.stringify(params.mcpServers) } })`)
      )
    )
    expect(error).toBeInstanceOf(AgentStartError)
    expect(error).toMatchObject({ message: expect.stringContaining('[redacted]') })
    expect(String(error)).not.toContain(TOKEN)
  })

  it('keeps header values shorter than 8 characters', async () => {
    const agent = rawAgent(`handlers['session/new'] = ({ id, params }) => {
      const message = params.mcpServers[0].headers.map((header) => header.value).join(' ')
      send({ id, error: { code: -32602, message } })
    }`)
    const headers = [
      { name: 'X-Short', value: 'short-1' },
      { name: 'X-Long', value: 'longer-1' }
    ]
    const error = await failure(start(agent, { headers }))
    expect(error).toMatchObject({ message: expect.stringMatching(/: \[redacted\] short-1 \[redacted\]$/) })
  })
})

describe('resumeAgentSession', () => {
  const quiet = { info: (message: string) => logLines.push(message), warn: (message: string) => logLines.push(message) }

  async function resume(agent: AgentDefinition, sessionId: string, mcpServers: McpServerConfig[], configOptions?: { configId: string; value: string }[]) {
    const session = await resumeAgentSession({ agent, cwd: dir, mcpServers, env: process.env, log: quiet, sessionId, configOptions })
    sessions.push(session)
    return session
  }

  it('continues a session in a new process with a longer server list and the given config values', async () => {
    const echo = (server: string) => ({ type: 'callTool', server, tool: 'echo', arguments: { text: 'hi' } }) as const
    const first = await startFakeAgent([{ type: 'say', text: 'Noted.' }, { type: 'end' }], { vendor: { tools: [] } })
    await first.prompt('remember a word', ignore)
    await first.close()
    // Each process of the fake agent reads the script at its start.
    await writeFile(join(dir, 'script.json'), JSON.stringify({ steps: [echo('second'), { type: 'end' }] } satisfies FakeAgentScript))

    const agent: AgentDefinition = {
      id: 'fake',
      ...fakeAgentCommand({ scriptPath: join(dir, 'script.json'), logPath: join(dir, 'log.jsonl') }),
      sessionMeta: { vendor: { tools: [] } }
    }
    const second = { ...gateway(), name: 'second' }
    const resumed = await resume(agent, first.sessionId, [gateway(), second], [{ configId: 'model', value: 'opus' }])
    expect(resumed.sessionId).toBe(first.sessionId)
    expect(await resumed.prompt('call the second server', ignore)).toEqual({ stopReason: 'end_turn' })

    expect(await logEntries('resumeSession')).toMatchObject([
      {
        sessionId: first.sessionId,
        cwd: dir,
        mcpServers: [
          { name: 'gateway', url: gateway().url },
          { name: 'second', url: second.url }
        ],
        meta: { vendor: { tools: [] } }
      }
    ])
    expect(await logEntries('callTool')).toMatchObject([{ server: 'second', result: { content: [{ type: 'text', text: 'gateway echo: hi' }] } }])
    const [newPid, resumedPid] = (await logEntries('initialize')).map((entry) => entry.pid)
    expect(resumedPid).not.toBe(newPid)
    expect(logLines.join('\n')).not.toContain(TOKEN)
  })

  it('sends the session metadata and the config values in session/resume, and no configOptions without values', async () => {
    const raw = rawAgent(`
      handlers.initialize = ({ id }) =>
        send({ id, result: { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { resume: {} } } } })
      handlers['session/resume'] = ({ id, params }) => {
        require('node:fs').appendFileSync(${JSON.stringify(join(dir, 'resumes.jsonl'))}, JSON.stringify(params) + '\\n')
        send({ id, result: {} })
      }
    `)
    const agent = { ...raw, sessionMeta: { vendor: { tools: [] } } }
    await resume(agent, 'stored', [gateway()], [{ configId: 'model', value: 'opus' }, { configId: 'effort', value: 'high' }])
    await resume(agent, 'stored', [gateway()])
    const requests = (await readFile(join(dir, 'resumes.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(requests).toMatchObject([
      {
        sessionId: 'stored',
        cwd: dir,
        _meta: { vendor: { tools: [] } },
        configOptions: [
          { configId: 'model', value: 'opus' },
          { configId: 'effort', value: 'high' }
        ]
      },
      { sessionId: 'stored', cwd: dir, _meta: { vendor: { tools: [] } } }
    ])
    expect(requests[1]).not.toHaveProperty('configOptions')
  })

  it('rejects and stops the process when the agent does not know the session', async () => {
    const error = await failure(resume({ id: 'fake', ...fakeAgentCommand({ scriptPath: await emptyScript(), logPath: join(dir, 'log.jsonl') }) }, 'no-such-session', [gateway()]))
    expect(error).toBeInstanceOf(AgentStartError)
    expect(error).toMatchObject({ message: expect.stringContaining('Resource not found') })
    const pid = (await logEntry('initialize'))?.pid as number
    await vi.waitFor(() => expect(isRunning(pid)).toBe(false))
  })

  it('rejects when the agent cannot resume a session', async () => {
    const error = await failure(resume(rawAgent(''), 'stored', [gateway()]))
    expect(error).toBeInstanceOf(AgentStartError)
    expect(error).toMatchObject({ message: expect.stringContaining('cannot resume a session') })
  })
})

describe('close', () => {
  it('stops the process, rejects the running prompt and is idempotent', async () => {
    const session = await startFakeAgent([{ type: 'wait', ms: 30_000 }, { type: 'end' }])
    const pid = (await logEntry('initialize'))?.pid as number
    expect(isRunning(pid)).toBe(true)
    const running = failure(session.prompt('wait', ignore))
    await vi.waitFor(async () => expect(await logEntry('prompt')).toBeDefined())
    await Promise.all([session.close(), session.close()])
    expect(isRunning(pid)).toBe(false)
    expect(await running).toBeInstanceOf(AgentExitedError)
    expect(await failure(session.prompt('late', ignore))).toBeInstanceOf(AgentExitedError)
    await session.close()
  })

  it('stops the agent and its child process when both ignore SIGTERM', async () => {
    const pidsPath = join(dir, 'pids')
    const session = await start(
      rawAgent(`
        process.on('SIGTERM', () => {})
        setInterval(() => {}, 1000)
        handlers['session/new'] = ({ id }) => {
          const source = 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); console.error("ready")'
          const child = require('node:child_process').spawn(process.execPath, ['-e', source], {
            stdio: ['ignore', 'inherit', 'pipe']
          })
          child.stderr.once('data', () => {
            require('node:fs').writeFileSync(${JSON.stringify(pidsPath)}, JSON.stringify([process.pid, child.pid]))
            send({ id, result: { sessionId: 'raw' } })
          })
        }
      `)
    )
    const pids = JSON.parse(await readFile(pidsPath, 'utf8')) as number[]
    expect(pids.map(isRunning)).toEqual([true, true])
    await session.close()
    expect(await session.exited).toMatchObject({ signal: 'SIGKILL' })
    await vi.waitFor(() => expect(pids.map(isRunning)).toEqual([false, false]))
  })

  it('leaves no timer that keeps the host process alive', async () => {
    const host = `
      import { startAgentSession } from ${JSON.stringify(new URL('./index.ts', import.meta.url).href)}
      const session = await startAgentSession({
        agent: ${JSON.stringify(rawAgent(''))},
        cwd: ${JSON.stringify(dir)},
        mcpServers: [],
        env: process.env,
        log: { info() {}, warn() {} }
      })
      await session.close()
      const closedAt = performance.now()
      process.on('exit', () => console.log(performance.now() - closedAt))
    `
    const child = spawn(process.execPath, ['--input-type=module', '-e', host], { stdio: ['ignore', 'pipe', 'inherit'] })
    const output = await text(child.stdout)
    expect(output).not.toBe('')
    expect(Number(output)).toBeLessThan(400)
  })
})
