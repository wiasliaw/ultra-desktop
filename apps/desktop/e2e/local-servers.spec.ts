import type { ElectronApplication } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { addConnector, approveAuthorizationInBrowser, expect, noteTools, readyClaude, send, test } from './fixtures'
import { processRuns } from './server-helpers'

type Entry = typeof import('../src/main/index')

test.use({ claude: readyClaude })

/** Answers Allow for a server as it is now. No screen does it yet, so the test calls the function that the screen will call. */
const approve = (app: ElectronApplication, id: string, upstreamUrls: Record<string, string>) =>
  app.evaluate(
    async ({ app }, input) => {
      const load = process.getBuiltinModule('node:module').createRequire(`${app.getAppPath()}/`)
      const { localServers } = load('./out/main/index.js') as Entry
      const server = await localServers.read(input.id)
      if (!server.ok) return server.error.kind
      const approved = await localServers.approve(input.id, { version: server.value.version, upstreamUrls: input.upstreamUrls })
      return approved.ok ? approved.value.state : approved.error.kind
    },
    { id, upstreamUrls }
  )

test('the agent stores a local server, corrects a refused one, and an update keeps or ends the approval by the rule', async ({
  electronApp,
  window,
  agent,
  startMcpServer,
  userDataDir
}) => {
  const notes = await startMcpServer({ name: 'notes', title: 'Notes', tools: noteTools() })
  await approveAuthorizationInBrowser(electronApp)
  await addConnector(window, notes.mcpUrl)
  await expect(window.getByRole('list', { name: 'Connectors' })).toContainText('Connected')

  const count = { name: 'count_notes', description: 'Counts the notes.', inputSchema: { type: 'object' }, readOnly: true }
  const server = {
    name: 'Notes',
    description: 'Counts your notes.',
    tools: [count],
    upstream: [{ connector: 'notes', tool: 'list_notes' }],
    code: `ultra.addTool('count_notes', () => 0)`
  }
  // The connector has the id "notes", so the server gets the next free one.
  const id = 'notes-2'
  const change = (args: Record<string, unknown>) => ({ type: 'callTool', server: 'ultra', tool: 'server_update', arguments: { id, ...args } }) as const
  await agent.script([
    {
      type: 'callTool',
      server: 'ultra',
      tool: 'server_create',
      arguments: { ...server, upstream: [{ connector: 'notes', tool: 'drop_notes' }], code: `\nimport { count } from 'count'` }
    },
    { type: 'callTool', server: 'ultra', tool: 'server_create', arguments: server },
    { type: 'say', text: 'Stored.' },
    { type: 'end' },
    change({ code: `ultra.addTool('count_notes', () => 1)` }),
    { type: 'say', text: 'Changed the code.' },
    { type: 'end' },
    change({ upstream: [...server.upstream, { connector: 'notes', tool: 'create_note' }] }),
    { type: 'say', text: 'Changed the reach.' },
    { type: 'end' }
  ])
  const conversation = window.getByRole('log', { name: 'Conversation' })
  const answers = async () =>
    (await agent.log()).flatMap((entry) => (entry.type === 'callTool' && 'result' in entry ? [(entry.result as { content: { text: string }[] }).content[0]!.text] : []))
  const files = async () => (await readdir(join(userDataDir, 'servers', id))).map((name) => name.replace(/[0-9a-f]{64}/, '<hash>')).sort()
  const manifest = async () => JSON.parse(await readFile(join(userDataDir, 'servers', id, 'manifest.json'), 'utf8')) as { codeHash: string }

  await send(window, 'Make a server that counts my notes')
  await expect(conversation.getByText('Stored.')).toBeVisible()
  await expect(conversation.getByRole('group', { name: 'server_create on Ultra Desktop: Failed' })).toHaveCount(1)
  await expect(conversation.getByRole('group', { name: 'server_create on Ultra Desktop: Succeeded' })).toHaveCount(1)
  const [refused, created] = await answers()
  expect(refused).toMatch(/^Nothing was stored\..*\n- code, line 2: the runtime has no import.*\n- upstream\.0: "notes" has no tool "drop_notes"\. Its tools: list_notes, create_note\.$/)
  expect(JSON.parse(created!)).toMatchObject({ id, result: 'created', state: 'needs-approval', note: expect.stringMatching(/^Stored, needs approval\./) })
  expect(await readdir(join(userDataDir, 'servers'))).toEqual([id])
  expect(await files()).toEqual(['code-<hash>.js', 'manifest.json', 'storage.json'])
  expect(await manifest()).toMatchObject({ id, name: 'Notes', tools: [count], upstream: server.upstream })

  expect(await approve(electronApp, id, { notes: notes.mcpUrl })).toBe('approved')

  await send(window, 'Fix the count')
  await expect(conversation.getByText('Changed the code.')).toBeVisible()
  expect(JSON.parse((await answers())[2]!)).toMatchObject({ id, result: 'updated', state: 'approved' })
  expect(await files()).toEqual(['approval.json', 'code-<hash>.js', 'manifest.json', 'snapshot.json', 'storage.json'])
  expect(await readFile(join(userDataDir, 'servers', id, `code-${(await manifest()).codeHash}.js`), 'utf8')).toBe(`ultra.addTool('count_notes', () => 1)`)

  await send(window, 'Let it create notes too')
  await expect(conversation.getByText('Changed the reach.')).toBeVisible()
  expect(JSON.parse((await answers())[3]!)).toMatchObject({ id, result: 'updated', state: 'needs-approval' })
  expect(await files()).toEqual(['code-<hash>.js', 'manifest.json', 'snapshot.json', 'storage.json'])
  // The app only read the tool list of the connector. It called no tool.
  expect(notes.calls).toEqual([])
})

test('a connector with the name of the local server gets another id', async ({ electronApp, window, startMcpServer }) => {
  const local = await startMcpServer({ name: 'local', title: 'Local', tools: noteTools() })
  await approveAuthorizationInBrowser(electronApp)
  await addConnector(window, local.mcpUrl)
  await expect(window.getByRole('list', { name: 'Connectors' })).toContainText('Connected')

  expect(await window.evaluate(async () => (await self.ultra.connectors.list()).map((connector) => connector.id))).toEqual(['local-2'])
})

test('the process that checks the code ends when the app crashes', async ({ electronApp, window }) => {
  await expect(window.getByRole('main')).toBeVisible()
  // This text holds the check for 23 seconds. The app would end it after 5 seconds.
  await electronApp.evaluate(({ app }) => {
    const load = process.getBuiltinModule('node:module').createRequire(`${app.getAppPath()}/`)
    const { localServers } = load('./out/main/index.js') as Entry
    void localServers.hostTools
      .find((tool) => tool.name === 'server_create')!
      .handler({
        name: 'Slow',
        description: 'Holds the check.',
        tools: [{ name: 'a', description: 'A.', inputSchema: { type: 'object' }, readOnly: true }],
        code: `(${'{a}={},'.repeat(149_000)}...b)=>0`
      })
  })
  const main = electronApp.process()
  const output = (command: string, args: string[]) => spawnSync(command, args, { encoding: 'utf8' }).stdout.trim()
  const check = () => Number(output('pgrep', ['-P', String(main.pid), '-f', 'node:vm']))
  await expect.poll(check).toBeGreaterThan(0)
  const pid = check()
  // The check has the whole text when it uses the CPU for longer than a start takes.
  const cpuSeconds = () => Number(output('/bin/ps', ['-o', 'cputime=', '-p', String(pid)]).split(':').at(-1))
  await expect.poll(cpuSeconds, { intervals: [50] }).toBeGreaterThan(0.5)

  main.kill('SIGKILL')

  try {
    await expect.poll(() => processRuns(pid), { timeout: 2_000 }).toBe(false)
  } finally {
    if (processRuns(pid)) process.kill(pid, 'SIGKILL')
  }
})
