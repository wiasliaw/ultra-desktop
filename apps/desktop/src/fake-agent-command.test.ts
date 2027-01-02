import { fakeAgentCommand } from '@ultra-desktop/agent-runner/testing'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { expect, it } from 'vitest'

it('starts the fake ACP agent from the command that the testing export returns', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fake-agent-command-'))
  const scriptPath = join(dir, 'script.json')
  await writeFile(scriptPath, '{"steps":[]}')
  const { command, args, env } = fakeAgentCommand({ scriptPath, logPath: join(dir, 'log.jsonl') })
  const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'inherit'] })
  try {
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } })}\n`
    )
    const first = await lines.next()
    if (first.done) throw new Error('the fake agent closed stdout before it replied')
    expect(JSON.parse(first.value)).toMatchObject({ id: 0, result: { protocolVersion: 1 } })
  } finally {
    child.kill()
    await rm(dir, { recursive: true, force: true })
  }
}, 30_000)
