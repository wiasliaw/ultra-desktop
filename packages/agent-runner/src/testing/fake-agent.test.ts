import {
  client,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  type ClientContext,
  type McpServer,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type ResumeSessionResponse,
  type SessionUpdate
} from '@agentclientprotocol/sdk'
import { toNodeHandler } from '@modelcontextprotocol/node'
import { createMcpHandler } from '@modelcontextprotocol/server'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createEchoServer } from './echo-mcp-server.ts'
import { fakeAgentCommand, readFakeAgentLog, type FakeAgentScript } from './index.ts'

let dir: string
let httpServer: Server
const children: ChildProcess[] = []

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fake-agent-'))
  const handler = createMcpHandler(() => createEchoServer('http-server'))
  httpServer = createServer(toNodeHandler(handler))
  httpServer.listen(0, '127.0.0.1')
  await once(httpServer, 'listening')
})

afterEach(async () => {
  for (const child of children.splice(0)) {
    child.kill()
  }
  httpServer.close()
  await rm(dir, { recursive: true, force: true })
})

async function startAgent(script: unknown) {
  const scriptPath = join(dir, 'script.json')
  const logPath = join(dir, 'log.jsonl')
  await writeFile(scriptPath, JSON.stringify(script))
  const { command, args, env } = fakeAgentCommand({ scriptPath, logPath })
  const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] })
  children.push(child)
  let stderr = ''
  child.stderr.on('data', (data: Buffer) => (stderr += data.toString()))
  const exited = once(child, 'close').then(([code]) => ({ code: code as number | null, stderr }))
  return { child, logPath, exited }
}

it('plays each turn of the script and logs prompts, tool results and permission answers', async () => {
  const script: FakeAgentScript = {
    steps: [
      { type: 'say', text: 'Hello from the fake agent.' },
      { type: 'callTool', server: 'http-server', tool: 'echo', arguments: { text: 'over http' } },
      { type: 'callTool', server: 'stdio-server', tool: 'echo', arguments: { text: 'over stdio' } },
      { type: 'requestPermission', title: 'Bash: ls', kind: 'execute', rawInput: { command: 'ls' } },
      { type: 'end' },
      { type: 'say', text: 'Second turn.' },
      { type: 'end' },
      { type: 'requestPermission', title: 'Bash: rm -rf build' },
      { type: 'say', text: 'This text never streams.' },
      { type: 'end' }
    ]
  }
  const { child, logPath } = await startAgent(script)
  const { port } = httpServer.address() as AddressInfo
  const chunks: string[] = []
  const permissionRequests: RequestPermissionRequest[] = []
  let answerPermission = async (): Promise<RequestPermissionResponse> => ({
    outcome: { outcome: 'selected', optionId: 'allow_once' }
  })

  const app = client({ name: 'test-client' })
    .onNotification(methods.client.session.update, ({ params }) => {
      if (params.update.sessionUpdate === 'agent_message_chunk' && params.update.content.type === 'text') {
        chunks.push(params.update.content.text)
      }
    })
    .onRequest(methods.client.session.requestPermission, ({ params }) => {
      permissionRequests.push(params)
      return answerPermission()
    })

  const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout))
  await app.connectWith(stream, async (agent) => {
    const init = await agent.request(methods.agent.initialize, {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {}
    })
    expect(init.protocolVersion).toBe(PROTOCOL_VERSION)

    const { sessionId } = await agent.request(methods.agent.session.new, {
      cwd: dir,
      mcpServers: [
        { type: 'http', name: 'http-server', url: `http://127.0.0.1:${port}/mcp`, headers: [] },
        {
          name: 'stdio-server',
          command: process.execPath,
          args: [fileURLToPath(new URL('./echo-mcp-server.ts', import.meta.url))],
          env: []
        }
      ]
    })
    const prompt = (text: string) =>
      agent.request(methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text }] })

    expect(await prompt('first')).toEqual({ stopReason: 'end_turn' })
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.join('')).toBe('Hello from the fake agent.')
    expect(permissionRequests).toEqual([
      expect.objectContaining({
        sessionId,
        toolCall: expect.objectContaining({ title: 'Bash: ls', kind: 'execute', rawInput: { command: 'ls' } }),
        options: expect.arrayContaining([expect.objectContaining({ optionId: 'allow_once', kind: 'allow_once' })])
      })
    ])

    chunks.length = 0
    expect(await prompt('second')).toEqual({ stopReason: 'end_turn' })
    expect(chunks.join('')).toBe('Second turn.')

    chunks.length = 0
    answerPermission = async () => {
      await agent.notify(methods.agent.session.cancel, { sessionId })
      return { outcome: { outcome: 'cancelled' } }
    }
    expect(await prompt('third')).toEqual({ stopReason: 'cancelled' })
    expect(chunks).toEqual([])

    await expect(prompt('fourth')).rejects.toMatchObject({ code: -32603 })

    const toolCallIds = permissionRequests.map((request) => request.toolCall.toolCallId)
    expect(await readFakeAgentLog(logPath)).toEqual([
      expect.objectContaining({ type: 'initialize', pid: child.pid }),
      {
        type: 'newSession',
        sessionId,
        cwd: dir,
        mcpServers: [{ name: 'http-server', url: `http://127.0.0.1:${port}/mcp` }, { name: 'stdio-server' }]
      },
      { type: 'prompt', sessionId, prompt: [{ type: 'text', text: 'first' }] },
      {
        type: 'callTool',
        sessionId,
        server: 'http-server',
        tool: 'echo',
        arguments: { text: 'over http' },
        result: { content: [{ type: 'text', text: 'http-server echo: over http' }] }
      },
      {
        type: 'callTool',
        sessionId,
        server: 'stdio-server',
        tool: 'echo',
        arguments: { text: 'over stdio' },
        result: { content: [{ type: 'text', text: 'stdio-server echo: over stdio' }] }
      },
      {
        type: 'requestPermission',
        sessionId,
        toolCallId: toolCallIds[0],
        title: 'Bash: ls',
        outcome: { outcome: 'selected', optionId: 'allow_once' }
      },
      { type: 'prompt', sessionId, prompt: [{ type: 'text', text: 'second' }] },
      { type: 'prompt', sessionId, prompt: [{ type: 'text', text: 'third' }] },
      { type: 'cancel', sessionId },
      {
        type: 'requestPermission',
        sessionId,
        toolCallId: toolCallIds[1],
        title: 'Bash: rm -rf build',
        outcome: { outcome: 'cancelled' }
      },
      { type: 'prompt', sessionId, prompt: [{ type: 'text', text: 'fourth' }] }
    ])
  })
}, 30_000)

it.each([
  ['a step misses a field', { steps: [{ type: 'say' }, { type: 'end' }] }],
  ['a step has an unknown type', { steps: [{ type: 'shrug', text: 'hmm' }, { type: 'end' }] }],
  ['the last step is not end', { steps: [{ type: 'say', text: 'no end' }] }],
  [
    'the current value of an option is not one of its values',
    { configOptions: { model: { currentValue: 'gamma', options: [{ value: 'alpha', name: 'Alpha' }] } }, steps: [] }
  ],
  [
    'two config options have the same id',
    {
      configOptions: {
        model: { currentValue: 'alpha', options: [{ value: 'alpha', name: 'Alpha' }] },
        others: [{ id: 'model', name: 'Model', currentValue: 'alpha', options: [{ value: 'alpha', name: 'Alpha' }] }]
      },
      steps: []
    }
  ]
])('exits at startup when %s', async (_, script) => {
  const { exited } = await startAgent(script)
  const { code, stderr } = await exited
  expect(code).not.toBe(0)
  expect(stderr).toContain('Invalid fake agent script')
}, 30_000)

const MODELS = {
  currentValue: 'default',
  options: [
    { value: 'default', name: 'Default', description: 'Alpha' },
    { value: 'alpha', name: 'Alpha', description: 'Alpha · For everyday tasks' },
    { value: 'beta', name: 'Beta' }
  ]
}
const EFFORTS = {
  currentValue: 'default',
  options: [
    { value: 'default', name: 'Default' },
    { value: 'low', name: 'Low' },
    { value: 'high', name: 'High' }
  ]
}
const OTHERS = [
  {
    id: 'ultracode',
    name: 'Ultracode',
    description: 'Dynamic workflows on every task, at any effort level',
    category: 'model_config',
    currentValue: 'off',
    options: [
      { value: 'on', name: 'On' },
      { value: 'off', name: 'Off' }
    ]
  },
  {
    id: 'mode',
    name: 'Mode',
    description: 'Session permission mode',
    category: 'mode',
    currentValue: 'default',
    options: [
      { value: 'default', name: 'Manual', description: 'Always ask before making changes' },
      { value: 'plan', name: 'Plan', description: 'Create a plan before making changes' }
    ]
  }
]

async function connect(
  child: ChildProcess,
  use: (agent: ClientContext, updates: SessionUpdate[]) => Promise<void>
): Promise<void> {
  const updates: SessionUpdate[] = []
  const app = client({ name: 'test-client' }).onNotification(methods.client.session.update, ({ params }) => {
    updates.push(params.update)
  })
  const stream = ndJsonStream(Writable.toWeb(child.stdin!), Readable.toWeb(child.stdout!))
  await app.connectWith(stream, async (agent) => {
    await agent.request(methods.agent.initialize, { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
    await use(agent, updates)
  })
}

function current(options: { id: string; currentValue: unknown }[] | null | undefined): Record<string, unknown> {
  return Object.fromEntries((options ?? []).map((option) => [option.id, option.currentValue]))
}

const NOTES_URL = 'http://127.0.0.1:9/mcp'
const NOTES: McpServer = { type: 'http', name: 'notes', url: NOTES_URL, headers: [] }

it('answers session/new with the config options of its script, as Claude Agent ACP builds them', async () => {
  const { child } = await startAgent({ configOptions: { model: MODELS, effort: EFFORTS, others: OTHERS }, steps: [] })

  await connect(child, async (agent) => {
    const { configOptions } = await agent.request(methods.agent.session.new, { cwd: dir, mcpServers: [] })

    expect(configOptions).toEqual([
      {
        id: 'model',
        name: 'Model',
        description: 'AI model to use',
        category: 'model',
        type: 'select',
        currentValue: 'default',
        options: [
          { value: 'default', name: 'Default', description: 'Alpha' },
          { value: 'alpha', name: 'Alpha', description: 'Alpha · For everyday tasks' },
          { value: 'beta', name: 'Beta' }
        ]
      },
      {
        id: 'effort',
        name: 'Effort',
        description: 'Available effort levels for this model',
        category: 'thought_level',
        type: 'select',
        currentValue: 'default',
        options: [
          { value: 'default', name: 'Default' },
          { value: 'low', name: 'Low' },
          { value: 'high', name: 'High' }
        ]
      },
      {
        id: 'ultracode',
        name: 'Ultracode',
        description: 'Dynamic workflows on every task, at any effort level',
        category: 'model_config',
        type: 'select',
        currentValue: 'off',
        options: [
          { value: 'on', name: 'On' },
          { value: 'off', name: 'Off' }
        ]
      },
      {
        id: 'mode',
        name: 'Mode',
        description: 'Session permission mode',
        category: 'mode',
        type: 'select',
        currentValue: 'default',
        options: [
          { value: 'default', name: 'Manual', description: 'Always ask before making changes' },
          { value: 'plan', name: 'Plan', description: 'Create a plan before making changes' }
        ]
      }
    ])
  })
}, 30_000)

it('records each config value that the client sets, and refuses an option or a value that the session does not have', async () => {
  const { child, logPath } = await startAgent({ configOptions: { model: MODELS, effort: EFFORTS, others: OTHERS }, steps: [] })

  await connect(child, async (agent) => {
    const { sessionId } = await agent.request(methods.agent.session.new, { cwd: dir, mcpServers: [] })
    const set = (configId: string, value: string) =>
      agent.request(methods.agent.session.setConfigOption, { sessionId, configId, value })

    expect(current((await set('model', 'alpha')).configOptions)).toEqual({ model: 'alpha', effort: 'default', ultracode: 'off', mode: 'default' })
    expect(current((await set('effort', 'low')).configOptions)).toEqual({ model: 'alpha', effort: 'low', ultracode: 'off', mode: 'default' })
    expect(current((await set('mode', 'plan')).configOptions)).toEqual({ model: 'alpha', effort: 'low', ultracode: 'off', mode: 'plan' })
    await expect(set('model', 'gamma')).rejects.toMatchObject({ code: -32602 })
    await expect(set('speed', 'fast')).rejects.toMatchObject({ code: -32602 })

    const other = await agent.request(methods.agent.session.new, { cwd: dir, mcpServers: [] })
    expect(current(other.configOptions)).toEqual({ model: 'default', effort: 'default', ultracode: 'off', mode: 'default' })

    const sets = (await readFakeAgentLog(logPath)).filter((entry) => entry.type === 'setConfigOption')
    expect(sets).toEqual([
      { type: 'setConfigOption', sessionId, configId: 'model', value: 'alpha' },
      { type: 'setConfigOption', sessionId, configId: 'effort', value: 'low' },
      { type: 'setConfigOption', sessionId, configId: 'mode', value: 'plan' }
    ])
  })
}, 30_000)

it('resumes a session with a new server list, also in a new agent process, and refuses a session that no process created', async () => {
  const echo = { type: 'callTool', server: 'http-server', tool: 'echo', arguments: { text: 'hi' } } as const
  const script: FakeAgentScript = { steps: [echo, { type: 'end' }, echo, { type: 'end' }] }
  const { port } = httpServer.address() as AddressInfo
  const servers = [{ type: 'http' as const, name: 'http-server', url: `http://127.0.0.1:${port}/mcp`, headers: [] }]
  const first = await startAgent(script)
  let sessionId = ''

  await connect(first.child, async (agent) => {
    ;({ sessionId } = await agent.request(methods.agent.session.new, { cwd: dir, mcpServers: [] }))
    await agent.request(methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'before' }] })
    await agent.request(methods.agent.session.resume, { sessionId, cwd: dir, mcpServers: servers })
    await agent.request(methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'after' }] })
  })
  first.child.kill()
  const second = await startAgent(script)
  await connect(second.child, async (agent) => {
    await agent.request(methods.agent.session.resume, { sessionId, cwd: dir, mcpServers: servers })
    await agent.request(methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'again' }] })
    await expect(
      agent.request(methods.agent.session.resume, { sessionId: 'no-such-session', cwd: dir, mcpServers: servers })
    ).rejects.toMatchObject({ code: -32002, data: { sessionId: 'no-such-session' } })
  })

  const log = await readFakeAgentLog(second.logPath)
  const calls = log.filter((entry) => entry.type === 'callTool')
  expect(calls.map((call) => ('result' in call ? call.result : call.error))).toEqual([
    'session/new did not pass an MCP server named http-server',
    { content: [{ type: 'text', text: 'http-server echo: hi' }] },
    { content: [{ type: 'text', text: 'http-server echo: hi' }] }
  ])
  const server = { name: 'http-server', url: `http://127.0.0.1:${port}/mcp` }
  expect(log.filter((entry) => entry.type === 'resumeSession')).toEqual([
    { type: 'resumeSession', sessionId, cwd: dir, mcpServers: [server] },
    { type: 'resumeSession', sessionId, cwd: dir, mcpServers: [server] }
  ])
}, 30_000)

it('resumes a session that never got a prompt only in the agent process that holds it', async () => {
  const first = await startAgent({ steps: [] })
  let sessionId = ''

  await connect(first.child, async (agent) => {
    ;({ sessionId } = await agent.request(methods.agent.session.new, { cwd: dir, mcpServers: [] }))
    await agent.request(methods.agent.session.resume, { sessionId, cwd: dir, mcpServers: [NOTES] })
  })
  first.child.kill()
  const second = await startAgent({ steps: [] })
  await connect(second.child, async (agent) => {
    await expect(agent.request(methods.agent.session.resume, { sessionId, cwd: dir, mcpServers: [NOTES] })).rejects.toMatchObject({
      code: -32002,
      data: { sessionId }
    })
  })
}, 30_000)

it('at a resume with another server list, resets model and effort to the defaults of the script, unless the resume sets them', async () => {
  const { child, logPath } = await startAgent({ configOptions: { model: MODELS, effort: EFFORTS }, steps: [] })

  await connect(child, async (agent) => {
    const { sessionId } = await agent.request(methods.agent.session.new, { cwd: dir, mcpServers: [] })
    await agent.request(methods.agent.session.setConfigOption, { sessionId, configId: 'model', value: 'alpha' })
    await agent.request(methods.agent.session.setConfigOption, { sessionId, configId: 'effort', value: 'low' })

    const plain = await agent.request(methods.agent.session.resume, { sessionId, cwd: dir, mcpServers: [NOTES] })
    expect(current(plain.configOptions)).toEqual({ model: 'default', effort: 'default' })

    // `configOptions` of session/resume is unstable in ACP, so the stable request type leaves it out.
    const withChoices = {
      sessionId,
      cwd: dir,
      mcpServers: [],
      configOptions: [
        { configId: 'model', value: 'beta' },
        { configId: 'effort', value: 'high' },
        { configId: 'speed', value: 'fast' }
      ]
    }
    const chosen = await agent.request<ResumeSessionResponse>(methods.agent.session.resume, withChoices)
    expect(current(chosen.configOptions)).toEqual({ model: 'beta', effort: 'high' })

    const resumes = (await readFakeAgentLog(logPath)).filter((entry) => entry.type === 'resumeSession')
    expect(resumes).toEqual([
      { type: 'resumeSession', sessionId, cwd: dir, mcpServers: [{ name: 'notes', url: NOTES_URL }] },
      {
        type: 'resumeSession',
        sessionId,
        cwd: dir,
        mcpServers: [],
        configOptions: [
          { configId: 'model', value: 'beta' },
          { configId: 'effort', value: 'high' }
        ]
      }
    ])
  })
}, 30_000)

it('keeps the running turn, model and effort at a resume with the same server list, and cancels the turn at a resume with another list', async () => {
  const { child } = await startAgent({
    configOptions: { model: MODELS, effort: EFFORTS },
    steps: [
      { type: 'say', text: 'Working.' },
      { type: 'wait', ms: 20_000 },
      { type: 'say', text: 'Never streams.' },
      { type: 'end' }
    ]
  })

  await connect(child, async (agent, updates) => {
    const { sessionId } = await agent.request(methods.agent.session.new, { cwd: dir, mcpServers: [NOTES] })
    await agent.request(methods.agent.session.setConfigOption, { sessionId, configId: 'model', value: 'alpha' })
    await agent.request(methods.agent.session.setConfigOption, { sessionId, configId: 'effort', value: 'low' })
    const answers: string[] = []
    const turn = agent.request(methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'work' }] })
    void turn.then(({ stopReason }) => answers.push(`prompt: ${stopReason}`))
    await expect.poll(() => updates.length).toBeGreaterThan(0)

    const same = await agent.request(methods.agent.session.resume, { sessionId, cwd: dir, mcpServers: [{ ...NOTES }] })
    answers.push('resume with the same list')
    expect(current(same.configOptions)).toEqual({ model: 'alpha', effort: 'low' })

    const other = await agent.request(methods.agent.session.resume, { sessionId, cwd: dir, mcpServers: [] })
    answers.push('resume with another list')
    expect(current(other.configOptions)).toEqual({ model: 'default', effort: 'default' })

    expect(await turn).toEqual({ stopReason: 'cancelled' })
    expect(answers).toEqual(['resume with the same list', 'prompt: cancelled', 'resume with another list'])
    const text = updates.flatMap((update) =>
      update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text' ? [update.content.text] : []
    )
    expect(text.join('')).toBe('Working.')
  })
}, 30_000)

it('logs the _meta of session/new and of session/resume', async () => {
  const { child, logPath } = await startAgent({ steps: [] })
  const meta = (allowedTools: string[]) => ({ claudeCode: { options: { tools: [], allowedTools } } })

  await connect(child, async (agent) => {
    const { sessionId } = await agent.request(methods.agent.session.new, { cwd: dir, mcpServers: [], _meta: meta(['mcp__ultra']) })
    await agent.request(methods.agent.session.resume, {
      sessionId,
      cwd: dir,
      mcpServers: [NOTES],
      _meta: meta(['mcp__ultra', 'mcp__notes'])
    })

    const sessions = (await readFakeAgentLog(logPath)).filter((entry) => entry.type === 'newSession' || entry.type === 'resumeSession')
    expect(sessions).toEqual([
      expect.objectContaining({ type: 'newSession', sessionId, meta: meta(['mcp__ultra']) }),
      expect.objectContaining({ type: 'resumeSession', sessionId, meta: meta(['mcp__ultra', 'mcp__notes']) })
    ])
  })
}, 30_000)

it('at a resume with other session options in _meta and the same server list, resets model and effort', async () => {
  const { child } = await startAgent({ configOptions: { model: MODELS, effort: EFFORTS }, steps: [] })
  const meta = (allowedTools: string[]) => ({ claudeCode: { options: { allowedTools } } })

  await connect(child, async (agent) => {
    const { sessionId } = await agent.request(methods.agent.session.new, { cwd: dir, mcpServers: [], _meta: meta([]) })
    await agent.request(methods.agent.session.setConfigOption, { sessionId, configId: 'model', value: 'alpha' })

    const same = await agent.request(methods.agent.session.resume, { sessionId, cwd: dir, mcpServers: [], _meta: meta([]) })
    expect(current(same.configOptions)).toEqual({ model: 'alpha', effort: 'default' })
    const other = await agent.request(methods.agent.session.resume, { sessionId, cwd: dir, mcpServers: [], _meta: meta(['mcp__notes']) })
    expect(current(other.configOptions)).toEqual({ model: 'default', effort: 'default' })
  })
}, 30_000)

it('sends a usage report with no cost at each usage step of a turn, and the report of the end step as the last update', async () => {
  const { child } = await startAgent({
    steps: [
      { type: 'say', text: 'Counted.' },
      { type: 'usage', used: 30_000, size: 200_000 },
      { type: 'say', text: 'More.' },
      { type: 'end', usage: { used: 76_000, size: 200_000, costUsd: 0.25 } },
      { type: 'say', text: 'No report.' },
      { type: 'end' }
    ]
  })

  await connect(child, async (agent, updates) => {
    const { sessionId } = await agent.request(methods.agent.session.new, { cwd: dir, mcpServers: [] })
    const prompt = (text: string) =>
      agent.request(methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text }] })

    await prompt('first')
    const reports = updates.flatMap((update, index) => (update.sessionUpdate === 'usage_update' ? [{ index, update }] : []))
    expect(reports.map(({ update }) => update)).toEqual([
      { sessionUpdate: 'usage_update', used: 30_000, size: 200_000 },
      { sessionUpdate: 'usage_update', used: 76_000, size: 200_000, cost: { amount: 0.25, currency: 'USD' } }
    ])
    expect(reports[0]!.update).not.toHaveProperty('cost')
    const kinds = updates.map((update) => update.sessionUpdate)
    expect(kinds.slice(0, reports[0]!.index)).toContain('agent_message_chunk')
    expect(kinds.slice(reports[0]!.index + 1, -1)).toContain('agent_message_chunk')
    expect(reports[1]!.index).toBe(updates.length - 1)

    updates.length = 0
    await prompt('second')
    expect(updates.map((update) => update.sessionUpdate)).not.toContain('usage_update')
  })
}, 30_000)
