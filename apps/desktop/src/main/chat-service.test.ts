import { fakeAgentCommand, readFakeAgentLog, type FakeAgentScript } from '@ultra-desktop/agent-runner/testing'
import type { AgentDefinition } from '@ultra-desktop/agent-runner'
import type { McpGateway } from '@ultra-desktop/mcp-gateway'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createChatService, type ChatService } from './chat-service'

let dir: string
let logPath: string
let agent: AgentDefinition
let releaseAgent: () => void
let chat: ChatService
let onAgentResolved: () => void

const noConnectors = { list: async () => [], onChange: () => () => undefined } as unknown as McpGateway
const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const agentPids = async () => (await readFakeAgentLog(logPath)).flatMap((entry) => (entry.type === 'initialize' ? [entry.pid] : []))
const prompts = async () => (await readFakeAgentLog(logPath)).filter((entry) => entry.type === 'prompt')

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'chat-service-'))
  logPath = join(dir, 'log.jsonl')
  const scriptPath = join(dir, 'script.json')
  const script: FakeAgentScript = { steps: [{ type: 'say', text: 'Hello.' }, { type: 'end' }, { type: 'say', text: 'Hello again.' }, { type: 'end' }] }
  await writeFile(scriptPath, JSON.stringify(script))
  await writeFile(logPath, '')
  agent = { id: 'fake-agent', ...fakeAgentCommand({ scriptPath, logPath }) }

  onAgentResolved = () => undefined
  // The test decides when the agent becomes known, so it can act while the agent starts.
  let release = () => undefined as void
  const held = new Promise<void>((resolve) => (release = resolve))
  releaseAgent = release
  chat = createChatService({
    gateway: noConnectors,
    hostTools: [],
    resolveAgent: async () => {
      await held
      onAgentResolved()
      return agent
    },
    workspaceDir: join(dir, 'workspace'),
    env: process.env,
    log: { info: () => undefined, warn: () => undefined },
    emit: () => undefined
  })
})

afterEach(async () => {
  releaseAgent()
  await chat.reset()
  await rm(dir, { recursive: true, force: true })
})

describe('while the agent starts', () => {
  it('Stop keeps the message and does not run the turn', async () => {
    const turn = chat.send('Hello')
    expect(chat.getState().status).toBe('starting')

    await chat.stop()
    releaseAgent()
    await turn

    expect(chat.getState()).toMatchObject({ status: 'idle', items: [{ kind: 'user', text: 'Hello' }] })
    expect(await prompts()).toEqual([])

    await chat.send('Hello after all')
    expect(chat.getState().items.at(-1)).toMatchObject({ kind: 'assistant', text: 'Hello.' })
  })

  it('a reset empties the conversation at once, keeps a message sent right after, and stops the first agent', async () => {
    const first = chat.send('First')
    const reset = chat.reset()
    expect(chat.getState()).toMatchObject({ status: 'idle', items: [] })

    const second = chat.send('Second')
    releaseAgent()
    await Promise.all([first, reset, second])

    expect(chat.getState().items).toMatchObject([
      { kind: 'user', text: 'Second' },
      { kind: 'assistant', text: 'Hello.' }
    ])
    const pids = await agentPids()
    expect(pids.length).toBeGreaterThan(0)
    expect(pids.filter(isAlive)).toHaveLength(1)
  })

  it('a reset while the agent process starts resolves after that process is gone, and so does a second reset', async () => {
    const resets: Promise<void>[] = []
    // A timer runs after the service went on to start the process.
    onAgentResolved = () => setTimeout(() => resets.push(chat.reset(), chat.reset()), 0)
    releaseAgent()
    const turn = chat.send('Hello')

    await vi.waitFor(() => expect(resets).toHaveLength(2))
    await resets[1]

    const pids = await agentPids()
    expect(pids).toHaveLength(1)
    expect(pids.filter(isAlive)).toEqual([])
    await Promise.all([resets[0], turn])
    expect(await prompts()).toEqual([])
  })
})
