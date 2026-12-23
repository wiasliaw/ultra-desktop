import {
  client,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  type RequestPermissionRequest,
  type RequestPermissionResponse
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
  const script: FakeAgentScript = [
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
  ['a step misses a field', [{ type: 'say' }, { type: 'end' }]],
  ['a step has an unknown type', [{ type: 'shrug', text: 'hmm' }, { type: 'end' }]],
  ['the last step is not end', [{ type: 'say', text: 'no end' }]]
])('exits at startup when %s', async (_, script) => {
  const { exited } = await startAgent(script)
  const { code, stderr } = await exited
  expect(code).not.toBe(0)
  expect(stderr).toContain('Invalid fake agent script')
}, 30_000)
