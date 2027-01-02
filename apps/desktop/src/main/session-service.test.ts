import { fakeAgentCommand, readFakeAgentLog, type FakeAgentLogEntry, type FakeAgentScript } from '@ultra-desktop/agent-runner/testing'
import type { ConnectorStatus, HostTool, McpGateway } from '@ultra-desktop/mcp-gateway'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatItem, ChatState } from '../shared/chat'
import type { SessionEvent, SessionView } from '../shared/sessions'
import { createSessionService, endOpenCalls, type SessionService } from './session-service'
import { createSessionStore, type SessionChange, type SessionStore } from './session-store'

vi.setConfig({ testTimeout: 30_000 })

type Steps = FakeAgentScript['steps']

const NOTES: ConnectorStatus = { id: 'notes', name: 'Notes', url: 'https://notes.example/mcp', state: 'connected' }
const TASKS: ConnectorStatus = { id: 'tasks', name: 'Tasks', url: 'https://tasks.example/mcp', state: 'connected' }

let sandbox: string
let userDataDir: string
let logPath: string
let connectors: ConnectorStatus[]
let connectorCalls: { connector: string; tool: string; args: unknown }[]
let scripts: string[]
let scriptCount: number
let events: SessionEvent[]
let store: SessionStore
let service: SessionService
/** Each agent start waits for this gate, so a test can act while the agent starts. */
let agentGate: Promise<void>
let onAgentResolved: () => void
/** Each record change and each delete of the service waits for these, so a test can act while the store writes. */
let beforeUpdate: (change: SessionChange) => Promise<void>
let beforeRemove: () => Promise<void>

const gateway = {
  list: async () => connectors,
  listTools: async () => ({ ok: true as const, value: [{ name: 'create_note', inputSchema: { type: 'object' } }] }),
  callTool: async (connector: string, tool: string, args: unknown) => {
    connectorCalls.push({ connector, tool, args })
    return { ok: true as const, value: { content: [{ type: 'text', text: 'created' }] } }
  },
  onChange: () => () => undefined
} as unknown as McpGateway

// The test stands in for the artifact service: its tool puts a card into the session of the agent that calls it.
const hostTools = (addCard: (card: { artifactId: string; title: string; action: 'created' | 'updated' }) => void): HostTool[] => [
  {
    name: 'make_card',
    description: 'Adds an artifact card.',
    inputSchema: { type: 'object' },
    handler: async (args) => {
      addCard({ artifactId: String(args.artifactId), title: String(args.title), action: 'created' })
      return { content: [{ type: 'text', text: 'ok' }] }
    }
  }
]

/** The script of the next agent process that starts. Without one, a process gets two short turns. */
async function nextAgent(steps: Steps, configOptions?: FakeAgentScript['configOptions']): Promise<void> {
  const path = join(sandbox, `script-${++scriptCount}.json`)
  await writeFile(path, JSON.stringify({ steps, ...(configOptions && { configOptions }) } satisfies FakeAgentScript))
  scripts.push(path)
}

// The fake agent applies only values that its script offers.
const MODEL_AND_EFFORT: FakeAgentScript['configOptions'] = {
  model: { currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'opus', name: 'Opus' }] },
  effort: { currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'high', name: 'High' }] }
}

/** A step of the service that waits until the test releases it. `reached` resolves when the service gets there. */
function holdPoint(): { readonly wait: () => Promise<void>; readonly reached: Promise<void>; readonly release: () => void } {
  let reach = () => undefined as void
  let release = () => undefined as void
  const reached = new Promise<void>((resolve) => (reach = resolve))
  const released = new Promise<void>((resolve) => (release = resolve))
  return {
    wait: () => {
      reach()
      return released
    },
    reached,
    release
  }
}

function startService(): SessionService {
  return createSessionService({
    store: {
      ...store,
      update: async (id, change) => {
        await beforeUpdate(change)
        return store.update(id, change)
      },
      remove: async (id) => {
        await beforeRemove()
        return store.remove(id)
      }
    },
    gateway,
    hostTools,
    resolveAgent: async () => {
      await agentGate
      onAgentResolved()
      const scriptPath = scripts.shift() ?? join(sandbox, 'default-script.json')
      return { id: 'fake-agent', ...fakeAgentCommand({ scriptPath, logPath }) }
    },
    workspaceDir: join(userDataDir, 'agent-workspace'),
    env: process.env,
    log: { info: () => undefined, warn: () => undefined },
    emit: (event) => events.push(event)
  })
}

// The user data folder sits four levels inside a folder that belongs to this test.
beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'session-service-'))
  userDataDir = join(sandbox, 'one', 'two', 'three', 'user-data')
  await mkdir(userDataDir, { recursive: true })
  logPath = join(sandbox, 'agent-log.jsonl')
  await writeFile(logPath, '')
  await writeFile(
    join(sandbox, 'default-script.json'),
    JSON.stringify({ steps: [{ type: 'say', text: 'Hello.' }, { type: 'end' }, { type: 'say', text: 'Hello again.' }, { type: 'end' }] } satisfies FakeAgentScript)
  )
  connectors = [NOTES]
  connectorCalls = []
  scripts = []
  scriptCount = 0
  events = []
  agentGate = Promise.resolve()
  onAgentResolved = () => undefined
  beforeUpdate = async () => undefined
  beforeRemove = async () => undefined
  store = createSessionStore({ userDataDir })
  service = startService()
})

afterEach(async () => {
  await service.close()
  await rm(sandbox, { recursive: true, force: true })
})

const log = () => readFakeAgentLog(logPath)
const logOf = async <Type extends FakeAgentLogEntry['type']>(type: Type) =>
  (await log()).filter((entry): entry is Extract<FakeAgentLogEntry, { type: Type }> => entry.type === type)
const agentPids = async () => (await logOf('initialize')).map((entry) => entry.pid)
const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** The state of a session as the window builds it from the view and the events after it. */
function screenOf(view: SessionView): () => ChatState {
  const start = events.length
  return () => {
    let state = view.chat
    for (const event of events.slice(start)) {
      if (event.type === 'chat' && event.sessionId === view.summary.id) state = reduceForTest(state, event.event)
    }
    return state
  }
}

const statusOf = (id: string) =>
  events.flatMap((event) => (event.type === 'summary' && event.summary.id === id ? [event.summary.status] : [])).at(-1)
const untilIdle = (id: string) => vi.waitFor(() => expect(statusOf(id)).toBe('idle'), { timeout: 20_000 })

async function stored(id: string): Promise<ChatItem[]> {
  return JSON.parse(await readFile(join(userDataDir, 'sessions', id, 'messages.json'), 'utf8')) as ChatItem[]
}
const textsOf = (items: readonly ChatItem[]) => items.flatMap((item) => (item.kind === 'user' || item.kind === 'assistant' ? [item.text] : []))

const { reduceChat: reduceForTest } = await import('../shared/chat')

describe('sessions that run at the same time', () => {
  it('keep their own messages when their events arrive in turns, in memory and on disk', async () => {
    // B starts while A waits. The waits leave B up to 2.4 s for the start of its agent.
    const turn = (name: string): Steps => [
      { type: 'say', text: `${name} one.` },
      { type: 'wait', ms: 1_200 },
      { type: 'say', text: `${name} two.` },
      { type: 'callTool', server: 'ultra', tool: 'make_card', arguments: { artifactId: `${name}-artifact`, title: `${name} card` } },
      { type: 'wait', ms: 1_200 },
      { type: 'say', text: `${name} three.` },
      { type: 'end' }
    ]
    await nextAgent(turn('Alpha'))
    await nextAgent(turn('Beta'))

    const a = await service.create('Question A')
    await vi.waitFor(() => expect(events.some((event) => event.type === 'chat' && event.sessionId === a.summary.id && event.event.type === 'text')).toBe(true))
    const b = await service.create('Question B')
    await Promise.all([untilIdle(a.summary.id), untilIdle(b.summary.id)])

    // The text events of the two sessions took turns: A, B, A, B at least.
    const order = events.flatMap((event) => (event.type === 'chat' && event.event.type === 'text' ? [event.sessionId] : []))
    const runs = order.filter((id, index) => id !== order[index - 1])
    expect(runs.slice(0, 4)).toEqual([a.summary.id, b.summary.id, a.summary.id, b.summary.id])

    for (const [view, name, question] of [
      [a, 'Alpha', 'Question A'],
      [b, 'Beta', 'Question B']
    ] as const) {
      // The end of a turn writes right after the status event.
      await vi.waitFor(async () => expect(textsOf(await stored(view.summary.id))).toEqual([question, `${name} one.${name} two.`, `${name} three.`]))
      expect((await stored(view.summary.id)).filter((item) => item.kind === 'artifact')).toMatchObject([
        { artifactId: `${name}-artifact`, title: `${name} card` }
      ])
    }
    const newSessions = await logOf('newSession')
    expect(new Set(newSessions.map((entry) => entry.sessionId)).size).toBe(2)
    expect((await store.read(a.summary.id))?.agentSessionId).not.toBe((await store.read(b.summary.id))?.agentSessionId)
    // Each session has its own agent process and its own endpoint. Each endpoint makes its own bearer token.
    expect(new Set(await agentPids()).size).toBe(2)
    const endpointOf = (entry: (typeof newSessions)[number]) => new URL(entry.mcpServers.find((server) => server.name === 'ultra')!.url!).origin
    expect(new Set(newSessions.map(endpointOf)).size).toBe(2)
  })

  it('keep "Allow for this session" in the session where the user gave it', async () => {
    const createNote = (title: string) => ({ type: 'callTool', server: 'notes', tool: 'create_note', arguments: { title } }) as const
    await nextAgent([createNote('A1'), createNote('A2'), { type: 'wait', ms: 60_000 }, { type: 'end' }])
    await nextAgent([createNote('B1'), { type: 'say', text: 'B done.' }, { type: 'end' }])
    const awaiting = (id: string) =>
      events.flatMap((event) =>
        event.type === 'chat' && event.sessionId === id && event.event.type === 'tool-status' && event.event.status === 'awaiting-approval' ? [event.event.id] : []
      )

    const a = await service.create('Write two notes')
    await vi.waitFor(() => expect(awaiting(a.summary.id)).toHaveLength(1))
    expect(connectorCalls).toEqual([])
    service.resolveApproval(a.summary.id, awaiting(a.summary.id)[0]!, 'allow-chat')
    // The second call of A needs no card. A keeps running.
    await vi.waitFor(() => expect(connectorCalls.map((call) => (call.args as { title: string }).title)).toEqual(['A1', 'A2']))
    expect(awaiting(a.summary.id)).toHaveLength(1)

    const b = await service.create('Write one note')
    const screenB = screenOf(b)
    await vi.waitFor(() => expect(awaiting(b.summary.id)).toHaveLength(1))
    expect(connectorCalls).toHaveLength(2)
    // The answer of B does not reach A, and the card of B waits for its own answer.
    service.resolveApproval(a.summary.id, awaiting(b.summary.id)[0]!, 'allow-once')
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(connectorCalls).toHaveLength(2)

    service.resolveApproval(b.summary.id, awaiting(b.summary.id)[0]!, 'deny')
    await untilIdle(b.summary.id)
    expect(connectorCalls).toHaveLength(2)
    expect(textsOf(screenB().items)).toEqual(['Write one note', 'B done.'])
  })
})

describe('while the agent starts', () => {
  it('Stop keeps the message and sends no prompt, and the next message starts the turn', async () => {
    let release = () => undefined as void
    agentGate = new Promise((resolve) => (release = resolve))
    const view = await service.create('Hello')
    expect(view.chat).toMatchObject({ status: 'starting', items: [{ kind: 'user', text: 'Hello' }] })

    await service.stop(view.summary.id)
    release()
    await untilIdle(view.summary.id)
    expect(await logOf('prompt')).toEqual([])
    expect(textsOf(await stored(view.summary.id))).toEqual(['Hello'])

    await service.send(view.summary.id, 'Hello after all')
    expect(textsOf(await stored(view.summary.id))).toEqual(['Hello', 'Hello after all', 'Hello.'])
  })

  it('a session that the user stops before its first prompt and leaves gets a new agent session when it opens again', async () => {
    let release = () => undefined as void
    agentGate = new Promise((resolve) => (release = resolve))
    const view = await service.create('Hello')
    const id = view.summary.id
    await service.stop(id)
    release()
    await untilIdle(id)
    expect(await logOf('prompt')).toEqual([])
    // Claude Code keeps a session only after its first prompt, so a resume of this one would fail.
    expect((await store.read(id))?.agentSessionId).toBeUndefined()

    service.openNew()
    await vi.waitFor(async () => expect((await agentPids()).filter(isAlive)).toEqual([]))
    const opened = await service.open(id)
    if (!opened.ok) throw new Error(opened.message)
    const screen = screenOf(opened.view)
    await service.send(id, 'Hello after all')
    expect(screen().status).toBe('idle')
    expect(textsOf(screen().items)).toEqual(['Hello', 'Hello after all', 'Hello.'])

    expect(await logOf('resumeSession')).toEqual([])
    const second = (await logOf('newSession'))[1]!
    expect((await logOf('prompt')).map((entry) => entry.sessionId)).toEqual([second.sessionId])
    expect(await store.read(id)).toMatchObject({ agentSessionId: second.sessionId, lastState: 'idle' })
  })

  it('the quit of the app resolves after the agent process is gone, and sends no prompt', async () => {
    const closes: Promise<void>[] = []
    // A timer runs after the service went on to start the process.
    onAgentResolved = () => setTimeout(() => closes.push(service.close(), service.close()), 0)
    const view = await service.create('Hello')

    await vi.waitFor(() => expect(closes).toHaveLength(2))
    await Promise.all(closes)
    const pids = await agentPids()
    expect(pids).toHaveLength(1)
    expect(pids.filter(isAlive)).toEqual([])
    expect(await logOf('prompt')).toEqual([])
    expect(textsOf(await stored(view.summary.id))).toEqual(['Hello'])
    expect((await store.read(view.summary.id))?.agentSessionId).toBeUndefined()
  })
})

describe('the messages of a session', () => {
  it('reach the disk during a turn after each event, and at once at the end of the turn', async () => {
    await nextAgent([
      { type: 'say', text: 'First answer.' },
      { type: 'end' },
      { type: 'say', text: 'Part one.' },
      { type: 'wait', ms: 700 },
      { type: 'callTool', server: 'ultra', tool: 'make_card', arguments: { artifactId: 'board', title: 'Board' } },
      { type: 'wait', ms: 700 },
      { type: 'say', text: 'Part two.' },
      { type: 'end' }
    ])
    const view = await service.create('Build a board')
    const id = view.summary.id
    expect(textsOf(await stored(id))).toEqual(['Build a board'])
    await untilIdle(id)

    let ended = false
    const turn = service.send(id, 'Go on').then(() => (ended = true))
    await vi.waitFor(async () => expect(textsOf(await stored(id))).toEqual(['Build a board', 'First answer.', 'Go on', 'Part one.']))
    await vi.waitFor(async () => expect((await stored(id)).map((item) => item.kind)).toEqual(['user', 'assistant', 'user', 'assistant', 'tool', 'artifact']))
    expect(ended).toBe(false)
    await turn

    const final = await stored(id)
    expect(final.map((item) => item.kind)).toEqual(['user', 'assistant', 'user', 'assistant', 'tool', 'artifact', 'assistant'])
    expect(final.at(-1)).toMatchObject({ kind: 'assistant', text: 'Part two.' })
    expect(final.find((item) => item.kind === 'tool')).toMatchObject({ tool: 'make_card', serverName: 'Ultra Desktop', status: 'succeeded' })
  })

  it('stay in the session on disk when the agent fails, with the error', async () => {
    await nextAgent([{ type: 'say', text: 'About to stop.' }, { type: 'exit', code: 3 }, { type: 'end' }])
    const view = await service.create('Hello')
    await vi.waitFor(() => expect(statusOf(view.summary.id)).toBe('failed'))

    await vi.waitFor(async () => expect((await stored(view.summary.id)).map((item) => item.kind)).toEqual(['user', 'assistant', 'error']))
    expect((await stored(view.summary.id)).at(-1)).toMatchObject({ message: expect.stringContaining('exit code 3') })
    await vi.waitFor(async () => expect((await store.read(view.summary.id))?.lastState).toBe('failed'))
  })
})

describe('a session that leaves the screen', () => {
  it('loses its agent process when it is idle, and keeps it while it runs until its turn ends', async () => {
    const idle = await service.create('First')
    await untilIdle(idle.summary.id)
    const [idlePid] = await agentPids()
    expect(isAlive(idlePid!)).toBe(true)

    await nextAgent([{ type: 'wait', ms: 1_000 }, { type: 'say', text: 'Done in the background.' }, { type: 'end' }])
    const running = await service.create('Second')
    await vi.waitFor(() => expect(isAlive(idlePid!)).toBe(false))
    await vi.waitFor(async () => expect(await agentPids()).toHaveLength(2))
    const runningPid = (await agentPids())[1]!

    service.openNew()
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(isAlive(runningPid)).toBe(true)
    await untilIdle(running.summary.id)
    await vi.waitFor(() => expect(isAlive(runningPid)).toBe(false))

    expect(textsOf(await stored(running.summary.id))).toEqual(['Second', 'Done in the background.'])
    await vi.waitFor(async () => expect((await store.read(running.summary.id))?.unread).toBe(true))
    expect((await store.read(idle.summary.id))?.unread).toBe(false)
    expect((await service.list()).map((summary) => summary.status)).toEqual(['idle', 'idle'])
  })

  it('resumes with the connectors of the moment it opens, and continues with the memory of the agent', async () => {
    const view = await service.create('Remember the word "kiwi"')
    const id = view.summary.id
    await untilIdle(id)
    const agentSessionId = (await store.read(id))!.agentSessionId!
    service.openNew()
    await vi.waitFor(async () => expect((await agentPids()).filter(isAlive)).toEqual([]))

    connectors = [NOTES, TASKS]
    await nextAgent([{ type: 'say', text: 'The word is kiwi.' }, { type: 'end' }])
    const opened = await service.open(id)
    expect(opened).toMatchObject({ ok: true, view: { summary: { id, status: 'idle' } } })
    if (!opened.ok) return
    expect(textsOf(opened.view.chat.items)).toEqual(['Remember the word "kiwi"', 'Hello.'])

    await vi.waitFor(async () => expect(await logOf('resumeSession')).toHaveLength(1))
    const [resume] = await logOf('resumeSession')
    expect(resume).toMatchObject({ sessionId: agentSessionId })
    expect(resume).not.toHaveProperty('configOptions')
    expect(resume!.mcpServers.map((server) => server.name).sort()).toEqual(['notes', 'tasks', 'ultra'])
    const screen = screenOf(opened.view)
    await service.send(id, 'What is the word?')
    expect(textsOf(screen().items)).toEqual(['Remember the word "kiwi"', 'Hello.', 'What is the word?', 'The word is kiwi.'])
    expect((await logOf('prompt')).map((entry) => entry.sessionId)).toEqual([agentSessionId, agentSessionId])
    expect(await logOf('newSession')).toHaveLength(1)
  })

  it('sends the stored model and effort with the resume', async () => {
    await nextAgent([{ type: 'say', text: 'Hi.' }, { type: 'end' }])
    const view = await service.create('Hello')
    await untilIdle(view.summary.id)
    await store.update(view.summary.id, { model: 'opus', effort: 'high' })
    service.openNew()

    await nextAgent([], MODEL_AND_EFFORT)
    await service.open(view.summary.id)
    await vi.waitFor(async () =>
      expect((await logOf('resumeSession')).at(-1)?.configOptions).toEqual([
        { configId: 'model', value: 'opus' },
        { configId: 'effort', value: 'high' }
      ])
    )
  })

  it('shows an error that says the session cannot continue when the resume fails, and keeps the messages', async () => {
    const view = await service.create('Hello')
    const id = view.summary.id
    await untilIdle(id)
    service.openNew()
    // The provider lost the data of the session.
    await store.update(id, { agentSessionId: 'lost-session' })

    const opened = await service.open(id)
    if (!opened.ok) throw new Error(opened.message)
    const screen = screenOf(opened.view)
    await vi.waitFor(() => expect(screen().status).toBe('failed'))
    expect(screen().items.map((item) => item.kind)).toEqual(['user', 'assistant', 'error'])
    expect(screen().items.at(-1)).toMatchObject({ message: expect.stringContaining('This session cannot continue') })

    await service.send(id, 'Are you there?')
    expect(screen().items).toHaveLength(3)
    expect(await logOf('prompt')).toHaveLength(1)
    await vi.waitFor(async () => expect((await store.read(id))?.lastState).toBe('failed'))

    // A failed session stays failed and starts no agent when it opens again.
    service.openNew()
    const started = (await agentPids()).length
    const again = await service.open(id)
    expect(again).toMatchObject({ ok: true, view: { summary: { status: 'failed' } } })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(await agentPids()).toHaveLength(started)
  })
})

describe('Restart on a failed session', () => {
  const crash: Steps = [{ type: 'say', text: 'About to stop.' }, { type: 'exit', code: 3 }, { type: 'end' }]

  it('resumes the same agent session with the stored model and effort, also when the failure is from before the app started', async () => {
    await nextAgent(crash)
    const view = await service.create('Remember the word "kiwi"')
    const id = view.summary.id
    await vi.waitFor(() => expect(statusOf(id)).toBe('failed'))
    const agentSessionId = (await store.read(id))!.agentSessionId!
    await store.update(id, { model: 'opus', effort: 'high' })
    await service.close()
    expect((await store.read(id))?.lastState).toBe('failed')

    service = startService()
    const opened = await service.open(id)
    if (!opened.ok) throw new Error(opened.message)
    expect(opened.view.summary.status).toBe('failed')
    const screen = screenOf(opened.view)
    await nextAgent([{ type: 'say', text: 'The word is kiwi.' }, { type: 'end' }], MODEL_AND_EFFORT)
    await service.restart(id)
    expect(screen().status).toBe('idle')
    await service.send(id, 'What is the word?')

    expect(screen().status).toBe('idle')
    expect(screen().items.map((item) => item.kind)).toEqual(['user', 'assistant', 'error', 'user', 'assistant'])
    expect(textsOf(screen().items)).toEqual(['Remember the word "kiwi"', 'About to stop.', 'What is the word?', 'The word is kiwi.'])
    expect(await logOf('resumeSession')).toMatchObject([
      {
        sessionId: agentSessionId,
        configOptions: [
          { configId: 'model', value: 'opus' },
          { configId: 'effort', value: 'high' }
        ]
      }
    ])
    expect((await logOf('prompt')).map((entry) => entry.sessionId)).toEqual([agentSessionId, agentSessionId])
    expect(await logOf('newSession')).toHaveLength(1)
    await vi.waitFor(async () => expect((await store.read(id))?.lastState).toBe('idle'))
  })

  it('shows that the session cannot continue when the resume fails, keeps the messages, and can try again', async () => {
    await nextAgent(crash)
    const view = await service.create('Hello')
    const id = view.summary.id
    await vi.waitFor(() => expect(statusOf(id)).toBe('failed'))
    service.openNew()
    // The provider lost the data of the session.
    await store.update(id, { agentSessionId: 'lost-session' })
    const opened = await service.open(id)
    if (!opened.ok) throw new Error(opened.message)
    const screen = screenOf(opened.view)
    const cannotContinue = () => screen().items.filter((item) => item.kind === 'error' && item.message.startsWith('This session cannot continue'))

    await service.restart(id)
    await vi.waitFor(() => expect(screen().status).toBe('failed'))
    expect(cannotContinue()).toHaveLength(1)
    expect(textsOf(screen().items)).toEqual(['Hello', 'About to stop.'])
    await service.send(id, 'Are you there?')
    expect(textsOf(screen().items)).toEqual(['Hello', 'About to stop.'])
    await vi.waitFor(async () => expect((await store.read(id))?.lastState).toBe('failed'))

    // The failed state does not hold a second try.
    const started = (await agentPids()).length
    await service.restart(id)
    await vi.waitFor(() => expect(cannotContinue()).toHaveLength(2))
    expect(await agentPids()).toHaveLength(started + 1)
    expect(await logOf('prompt')).toHaveLength(1)
    expect(await logOf('resumeSession')).toEqual([])
  })
})

describe('two actions on one session at the same time', () => {
  /** A session with one turn that is not on the screen and has no agent. */
  async function leftSession(): Promise<string> {
    const view = await service.create('Hello')
    await untilIdle(view.summary.id)
    service.openNew()
    await vi.waitFor(async () => expect((await agentPids()).filter(isAlive)).toEqual([]))
    return view.summary.id
  }

  it('an unread session that the user leaves while it opens starts no agent', async () => {
    const id = await leftSession()
    await store.update(id, { unread: true })
    const unreadWrite = holdPoint()
    beforeUpdate = (change) => (change.unread === false ? unreadWrite.wait() : Promise.resolve())

    const opening = service.open(id)
    await unreadWrite.reached
    service.openNew()
    unreadWrite.release()
    expect(await opening).toMatchObject({ ok: true })
    await service.close()
    // An agent that started now would have no session on the screen to end it.
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    expect(await agentPids()).toHaveLength(1)
    expect((await agentPids()).filter(isAlive)).toEqual([])
  })

  it('a message that comes while the session is archived starts no turn, and the session can be deleted after', async () => {
    // A second turn would still run when the archive ends the agent.
    await nextAgent([{ type: 'say', text: 'Hello.' }, { type: 'end' }, { type: 'wait', ms: 60_000 }, { type: 'end' }])
    const view = await service.create('Hello')
    const id = view.summary.id
    const screen = screenOf(view)
    await untilIdle(id)
    const archiveWrite = holdPoint()
    beforeUpdate = (change) => (change.archived === true ? archiveWrite.wait() : Promise.resolve())

    const archiving = service.setArchived(id, true)
    await archiveWrite.reached
    const sending = service.send(id, 'One more')
    archiveWrite.release()
    expect(await archiving).toEqual({ ok: true })
    await sending

    expect(statusOf(id)).toBe('idle')
    expect(await service.remove(id)).toEqual({ ok: true })
    expect(textsOf(screen().items)).toEqual(['Hello', 'Hello.'])
    expect(await logOf('prompt')).toHaveLength(1)
    expect(await store.list()).toEqual([])
  })

  it('an open that comes while the session is deleted finds no session and starts no agent', async () => {
    const id = await leftSession()
    const removal = holdPoint()
    beforeRemove = () => removal.wait()

    const removing = service.remove(id)
    await removal.reached
    const opening = service.open(id)
    removal.release()
    expect(await removing).toEqual({ ok: true })
    expect(await opening).toEqual({ ok: false, message: 'This session no longer exists.' })
    // The quit waits for every agent that the service holds.
    await service.close()
    expect(await logOf('resumeSession')).toEqual([])
    expect(await agentPids()).toHaveLength(1)
    expect(await store.list()).toEqual([])
  })
})

describe('a restart', () => {
  it('shows the stored sessions with their messages, and ends the tool calls that were open', async () => {
    const view = await service.create('Before the restart')
    await untilIdle(view.summary.id)
    await service.close()
    const items = await stored(view.summary.id)
    await store.writeMessages(view.summary.id, [
      ...items,
      { kind: 'tool', id: 'call-1', serverName: 'Notes', tool: 'create_note', args: {}, status: 'awaiting-approval' }
    ])

    service = startService()
    expect((await service.list()).map((summary) => summary.title)).toEqual([view.summary.title])
    const opened = await service.open(view.summary.id)
    expect(opened).toMatchObject({ ok: true, view: { chat: { status: 'idle' } } })
    if (!opened.ok) return
    expect(opened.view.chat.items.map((item) => (item.kind === 'tool' ? item.status : item.kind))).toEqual(['user', 'assistant', 'denied'])
  })

  it('ends a waiting call as denied and a running call as failed', () => {
    const tool = (status: 'awaiting-approval' | 'running' | 'succeeded') =>
      ({ kind: 'tool', id: status, serverName: 'Notes', tool: 'create_note', args: {}, status }) as const
    expect(endOpenCalls([tool('awaiting-approval'), tool('running'), tool('succeeded')]).map((item) => item.kind === 'tool' && item.status)).toEqual([
      'denied',
      'failed',
      'succeeded'
    ])
  })
})

describe('the actions on a session', () => {
  it('names sessions by date and number, and renames, pins, archives and deletes them', async () => {
    const first = await service.create('One')
    await untilIdle(first.summary.id)
    const second = await service.create('Two')
    await untilIdle(second.summary.id)
    expect(first.summary.title).toMatch(/^\d{4}-\d{2}-\d{2} #1$/)
    expect(second.summary.title).toMatch(/ #2$/)

    expect(await service.rename(first.summary.id, '  Inventory tool  ')).toMatchObject({ title: 'Inventory tool' })
    expect(await service.rename(first.summary.id, '   ')).toBeUndefined()
    expect(await service.setPinned(first.summary.id, true)).toMatchObject({ pinned: true })
    expect(await service.setArchived(second.summary.id, true)).toEqual({ ok: true })
    // An archived session takes no message and has no agent.
    await vi.waitFor(async () => expect((await agentPids()).filter(isAlive)).toEqual([]))
    await service.send(second.summary.id, 'Ignored')
    expect(await logOf('prompt')).toHaveLength(2)

    expect(await service.list()).toMatchObject([
      { id: second.summary.id, archived: true },
      { id: first.summary.id, title: 'Inventory tool', pinned: true, archived: false }
    ])
    expect(await service.remove(second.summary.id)).toEqual({ ok: true })
    expect((await service.list()).map((summary) => summary.id)).toEqual([first.summary.id])
    expect(events.at(-1)).toEqual({ type: 'removed', sessionId: second.summary.id })
    const third = await service.create('Three')
    expect(third.summary.title).toMatch(/ #3$/)
  })

  it('refuses to archive or delete a session while it runs', async () => {
    await nextAgent([{ type: 'wait', ms: 60_000 }, { type: 'end' }])
    const view = await service.create('Long work')
    expect(await service.setArchived(view.summary.id, true)).toEqual({ ok: false, message: 'Stop the session first.' })
    expect(await service.remove(view.summary.id)).toEqual({ ok: false, message: 'Stop the session first.' })
    await service.stop(view.summary.id)
    await untilIdle(view.summary.id)
    expect(await service.remove(view.summary.id)).toEqual({ ok: true })
    expect(await store.list()).toEqual([])
  })

  it('finds a session by a word of its messages', async () => {
    await nextAgent([{ type: 'say', text: 'Set the THRESHOLD to 5.' }, { type: 'end' }])
    const view = await service.create('Which limit?')
    await untilIdle(view.summary.id)
    await vi.waitFor(async () => expect(textsOf(await stored(view.summary.id))).toHaveLength(2))
    expect(await service.search('threshold')).toEqual([{ summary: expect.objectContaining({ id: view.summary.id }), snippet: 'Set the THRESHOLD to 5.' }])
    expect(await service.search('nowhere')).toEqual([])
  })
})
