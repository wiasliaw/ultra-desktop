import type { ElectronApplication } from '@playwright/test'
import { readdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, readyClaude, test } from './fixtures'
import { agentTool, approve, COUNTER_SERVER, createServer, eventsIn, inService, processRuns, serversOf, serverWindows, toolsIn } from './server-helpers'

// Each server here takes the way of the app: the agent stores it with its tool,
// the user approves it, and the service runs it.

test.use({ claude: readyClaude })

const NOTES_SERVER = `
ultra.addTool('read', async ({ key }) => ({ value: await ultra.storage.get(key) }))
ultra.addTool('write', async ({ key, value }) => { await ultra.storage.set(key, value) })
ultra.addTool('remove', async ({ key }) => { await ultra.storage.delete(key) })
ultra.addTool('keys', () => ultra.storage.list())
`

const update = async (app: ElectronApplication, id: string, changes: Record<string, unknown>) =>
  JSON.parse((await agentTool(app, 'server_update', { id, ...changes })).text) as { result: string; state: string; reason?: string }

test('no line of a server runs without an approval', async ({ launcher, userDataDir }) => {
  const folder = (id: string) => join(userDataDir, 'servers', id)
  const storage = async (id: string) => JSON.parse(await readFile(join(folder(id), 'storage.json'), 'utf8')) as unknown
  const code = `void ultra.storage.set('ran', true)\n${NOTES_SERVER}`
  const first = await launcher.launch()
  await expect((await first.firstWindow()).getByRole('main')).toBeVisible()
  const id = await createServer(first, 'waiting', code)
  // A server that runs shows that the start of the app is over.
  await serversOf(first).start('running', code)
  await first.close()

  const app = await launcher.launch()
  await app.firstWindow()
  await expect.poll(() => storage('running')).toEqual({ ran: 'true' })
  const refused = { ok: false, message: 'The user did not approve this server yet.' }
  expect(await serversOf(app).call(id, 'keys')).toEqual(refused)
  expect(await update(app, id, { code: `${code}\n// 2` })).toMatchObject({ result: 'updated', state: 'needs-approval' })
  expect(await serversOf(app).call(id, 'keys')).toEqual(refused)
  await writeFile(join(userDataDir, 'import.json'), JSON.stringify({ format: 'ultra-desktop-local-server-storage-1', entries: {} }))
  expect(await inService(app, 'importData', id, join(userDataDir, 'import.json'))).toMatchObject({ ok: true, value: { state: 'needs-approval' } })
  expect(await serverWindows(app)).toHaveLength(1)
  expect(await storage(id)).toEqual({})

  // The same program does run after the approval.
  expect(await approve(app, id)).toMatchObject({ state: 'running' })
  await expect.poll(() => storage(id)).toEqual({ ran: 'true' })
  expect(await serverWindows(app)).toHaveLength(2)
})

test('an approved server starts with the app and has the data that it stored before the app died', async ({ launcher, userDataDir }) => {
  const first = await launcher.launch()
  await first.firstWindow()
  const id = 'notes'
  await serversOf(first).start(id, NOTES_SERVER)
  const note = { title: '買牛奶', tags: ['home'], done: false }
  expect(await serversOf(first).call(id, 'write', { key: 'note 1', value: note })).toEqual({ ok: true, value: null })
  const exited = new Promise((resolve) => first.process().once('exit', resolve))
  first.process().kill('SIGKILL')
  await exited
  expect(JSON.parse(await readFile(join(userDataDir, 'servers', id, 'storage.json'), 'utf8'))).toEqual({ 'note 1': JSON.stringify(note) })

  const app = await launcher.launch()
  await app.firstWindow()
  // Nobody asked for the server, and it runs.
  await expect.poll(async () => (await serverWindows(app)).length).toBe(1)
  expect(await serversOf(app).call(id, 'read', { key: 'note 1' })).toEqual({ ok: true, value: { value: note } })
})

test('a second app on the same user data folder ends, shows the window of the first one, and changes no data', async ({ electronApp, window, launcher, userDataDir }) => {
  await expect(window.getByRole('main')).toBeVisible()
  const servers = serversOf(electronApp)
  await servers.start('notes', NOTES_SERVER)
  expect(await servers.call('notes', 'write', { key: 'before', value: 1 })).toEqual({ ok: true, value: null })
  const minimized = () => electronApp.evaluate(({ BrowserWindow, session }) => BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.session === session.defaultSession)!.isMinimized())
  await electronApp.evaluate(({ BrowserWindow, session }) => BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.session === session.defaultSession)!.minimize())
  await expect.poll(minimized).toBe(true)

  const second = launcher.run()
  const written: string[] = []
  for (let i = 0; i < 20; i++) {
    const { ok } = await servers.call('notes', 'write', { key: `during ${i}`, value: i })
    if (ok) written.push(`during ${i}`)
  }

  expect(await second).toEqual({ exitCode: 0, output: expect.stringContaining('Ultra Desktop already runs with this user data folder.') })
  await expect.poll(minimized).toBe(false)
  expect(await servers.call('notes', 'write', { key: 'after', value: 1 })).toEqual({ ok: true, value: null })
  expect(written).toHaveLength(20)
  const stored = JSON.parse(await readFile(join(userDataDir, 'servers', 'notes', 'storage.json'), 'utf8')) as object
  expect(Object.keys(stored).sort()).toEqual(['before', ...written, 'after'].sort())
  expect(await serverWindows(electronApp)).toHaveLength(1)
})

test('an app that died on a computer with another name does not hold the user data folder', async ({ launcher, userDataDir }) => {
  // The form of the lock of Chromium: the name of the computer and a process that does not run.
  await symlink('another-computer.invalid-999999', join(userDataDir, 'SingletonLock'))
  const app = await launcher.launch()
  await expect((await app.firstWindow()).getByRole('main')).toBeVisible()
})

test('the app starts when it cannot read the folder of the servers, and says why no server runs', async ({ launcher, userDataDir }) => {
  await writeFile(join(userDataDir, 'servers'), 'not a folder')
  const app = await launcher.launch()
  await expect((await app.firstWindow()).getByRole('main')).toBeVisible()
  await expect.poll(() => launcher.output.join('')).toContain('the local servers did not start: Error: ENOTDIR')
})

test('a program whose tools differ from its manifest does not run, and the reason names the tool', async ({ electronApp, window }) => {
  await expect(window.getByRole('main')).toBeVisible()
  const code = `ultra.addTool('add', () => 1)\nultra.addTool('reset', () => 2)`
  const [add, reset] = toolsIn(code)
  const cases = [
    { name: 'missing', tools: [add!, reset!, { ...add!, name: 'undo' }], reason: /^The manifest lists the tool undo, but the program does not add it\./ },
    { name: 'extra', tools: [add!], reason: /^The program adds the tool reset, but the manifest does not list it\.$/ }
  ]
  for (const { name, tools, reason } of cases) {
    expect(await approve(electronApp, await createServer(electronApp, name, code, tools)), name).toMatchObject({ state: 'error', reason: expect.stringMatching(reason) })
  }
  const late = `ultra.addTool('add', () => 1)\nsetTimeout(() => ultra.addTool('reset', () => 2))`
  expect(await approve(electronApp, await createServer(electronApp, 'late', late, [add!, reset!]))).toMatchObject({ state: 'error', reason: expect.stringContaining('the tool reset') })
  expect(await serverWindows(electronApp)).toEqual([])
})

test('a schema that the app cannot use fails the start before a line of the program runs, and the reason names the tool', async ({ electronApp, window, userDataDir }) => {
  await expect(window.getByRole('main')).toBeVisible()
  const code = `void ultra.storage.set('ran', true)\nultra.addTool('match', () => 'matched')\nultra.addTool('other', () => 'other')`
  const [match, other] = toolsIn(code)
  const cases = [
    { name: 'pattern', text: { type: 'string', pattern: '\\@' }, reason: 'Invalid regular expression: /\\@/u' },
    { name: 'reference', text: { $ref: '#/nowhere' }, reason: 'The $ref "#/nowhere" leads nowhere.' }
  ]
  for (const { name, text, reason } of cases) {
    const id = await createServer(electronApp, name, code, [other!, { ...match!, inputSchema: { type: 'object', properties: { text } } }])
    const server = await approve(electronApp, id)
    expect(server, name).toMatchObject({ state: 'error', reason: expect.stringContaining('The app cannot use the input schema of the tool match.') })
    expect('reason' in server && server.reason, name).toContain(reason)
    expect(await serversOf(electronApp).call(id, 'other'), name).toMatchObject({ ok: false, message: expect.stringContaining('The server did not start.') })
    expect(JSON.parse(await readFile(join(userDataDir, 'servers', id, 'storage.json'), 'utf8')), name).toEqual({})
  }
})

test('a call that does not fit the manifest never reaches the program', async ({ electronApp, window }) => {
  await expect(window.getByRole('main')).toBeVisible()
  const code = `
    let calls = 0
    ultra.addTool('greet', ({ name }) => { calls++; return 'Hello ' + name })
    ultra.addTool('calls', () => calls)`
  const [greet, calls] = toolsIn(code)
  const id = await createServer(electronApp, 'greeter', code, [
    { ...greet!, inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false } },
    calls!
  ])
  const { version } = await approve(electronApp, id)
  const servers = serversOf(electronApp)
  const count = () => servers.call(id, 'calls')

  const message = 'The arguments do not match the input schema of the tool greet.'
  expect(await servers.call(id, 'greet', { name: 7 })).toEqual({ ok: false, message: expect.stringContaining(message) })
  expect(await servers.call(id, 'greet', {})).toEqual({ ok: false, message: expect.stringContaining('required property "name"') })
  expect(await servers.call(id, 'greet', { name: 'Mika', more: 1 })).toEqual({ ok: false, message: expect.stringContaining(message) })
  expect(await servers.call(id, 'delete_all')).toEqual({ ok: false, message: 'This server has no tool delete_all. Its tools: greet, calls.' })
  expect(await inService(electronApp, 'callTool', id, { tool: 'greet', args: '{"name":"Mika"}', version: 'f'.repeat(64) })).toEqual({
    ok: false,
    message: 'The server changed after this call was checked. Read its tools again and repeat the call.'
  })
  for (const args of ['', '{"name":"Mika"', '{"name":"Mika"}); alert(1); ({}']) {
    expect(await inService(electronApp, 'callTool', id, { tool: 'greet', args, version }), args).toEqual({ ok: false, message: 'The arguments for the tool greet are not JSON.' })
  }
  expect(await inService(electronApp, 'callTool', id, { tool: 'greet', args: '["Mika"]', version })).toEqual({ ok: false, message: expect.stringContaining(message) })
  expect(await count()).toEqual({ ok: true, value: 0 })
  expect(await inService(electronApp, 'callTool', id, { tool: 'greet', args: '{"name":"Mika"}', version })).toEqual({ ok: true, json: '"Hello Mika"' })
  expect(await count()).toEqual({ ok: true, value: 1 })
})

test('a program stores JSON values by key, and a set that fails says why', async ({ electronApp, window, userDataDir }) => {
  await expect(window.getByRole('main')).toBeVisible()
  const servers = serversOf(electronApp)
  await servers.start(
    'store',
    `const failed = (promise) => promise.then(() => 'stored', (error) => error.message)
    ultra.addTool('values', async () => {
      const { storage } = ultra
      const before = [await storage.get('a'), await storage.list()]
      await Promise.all([storage.set('b', { list: [1, null, '字'] }), storage.set('a', null), storage.set('__proto__', 'own'), storage.set('c', 0)])
      await storage.delete('c')
      await storage.delete('never there')
      const value = await storage.get('b')
      value.list.push('only in this copy')
      return { before, keys: await storage.list(), a: await storage.get('a'), b: await storage.get('b'), proto: await storage.get('__proto__'), gone: (await storage.get('c')) === undefined }
    })
    ultra.addTool('order', async () => {
      const reads = []
      for (let i = 0; i < 200; i++) { void ultra.storage.set('n', i); reads.push(ultra.storage.get('n')) }
      return (await Promise.all(reads)).every((value, i) => value === i)
    })
    ultra.addTool('refused', async () => {
      const large = 'x'.repeat(999_000)
      const messages = [await failed(ultra.storage.set('f', () => 1)), await failed(ultra.storage.set({}, 1)), await failed(ultra.storage.get(''))]
      for (let i = 0; i < 5; i++) await ultra.storage.set('large ' + i, large)
      messages.push(await failed(ultra.storage.set('large 5', large)))
      await ultra.storage.delete('large 0')
      messages.push(await failed(ultra.storage.set('large 5', large)))
      return messages
    })`
  )

  expect(await servers.call('store', 'values')).toEqual({
    ok: true,
    // JSON has no undefined, so the missing value arrives as null.
    value: { before: [null, []], keys: ['__proto__', 'a', 'b'], a: null, b: { list: [1, null, '字'] }, proto: 'own', gone: true }
  })
  const stored = await readFile(join(userDataDir, 'servers', 'store', 'storage.json'), 'utf8')
  expect(new Map(Object.entries(JSON.parse(stored) as object))).toEqual(new Map([['b', '{"list":[1,null,"字"]}'], ['a', 'null'], ['__proto__', '"own"']]))
  expect(await servers.call('store', 'order')).toEqual({ ok: true, value: true })
  expect(await servers.call('store', 'refused')).toEqual({
    ok: true,
    value: [
      'The value is not a JSON value. To remove a key, call ultra.storage.delete.',
      'A storage key is a text of 1 to 200 characters.',
      'A storage key is a text of 1 to 200 characters.',
      'The storage is full. It holds at most 10,000 keys and 5,000,000 characters of keys and JSON values. Delete something first.',
      'stored'
    ]
  })
})

test('a call that awaits hundreds of changes succeeds each time', async ({ electronApp, window }) => {
  test.setTimeout(90_000)
  await expect(window.getByRole('main')).toBeVisible()
  const servers = serversOf(electronApp)
  await servers.start(
    'notes',
    `let calls = 0
    ultra.addTool('write', async ({ count }) => {
      for (let i = 0; i < count; i++) await ultra.storage.set('note ' + (i % 500), { title: 'note ' + i })
      return ++calls
    })`
  )
  const times: number[] = []
  // The calls go on until together they take more than the 10 seconds of work that a server has between its calls.
  // A fixed number of calls takes less than that on a fast machine.
  while (times.reduce((sum, ms) => sum + ms, 0) <= 12_000) {
    const began = Date.now()
    // The program counts in memory, so the count also shows that it never started again.
    expect(await servers.call('notes', 'write', { count: 600 })).toEqual({ ok: true, value: times.length + 1 })
    times.push(Date.now() - began)
  }
  console.log(JSON.stringify({ callsWith600AwaitedChangesMs: times }))
})

test('a server cannot read or write the storage of another server', async ({ electronApp, window, userDataDir }) => {
  await expect(window.getByRole('main')).toBeVisible()
  const servers = serversOf(electronApp)
  await servers.start('first', NOTES_SERVER)
  await servers.start('second', NOTES_SERVER)
  await servers.call('first', 'write', { key: 'secret', value: 'of the first' })

  expect(await servers.call('second', 'keys')).toEqual({ ok: true, value: [] })
  expect(await servers.call('second', 'read', { key: 'secret' })).toEqual({ ok: true, value: {} })
  for (const key of ['../first/secret', 'first/secret', '../../first/storage.json']) expect(await servers.call('second', 'read', { key })).toEqual({ ok: true, value: {} })
  await servers.call('second', 'write', { key: 'secret', value: 'of the second' })
  await servers.call('second', 'write', { key: '../first/storage.json', value: 'escaped' })

  expect(await servers.call('first', 'read', { key: 'secret' })).toEqual({ ok: true, value: { value: 'of the first' } })
  const stored = async (id: string) => JSON.parse(await readFile(join(userDataDir, 'servers', id, 'storage.json'), 'utf8')) as unknown
  expect(await stored('first')).toEqual({ secret: '"of the first"' })
  expect(await stored('second')).toEqual({ secret: '"of the second"', '../first/storage.json': '"escaped"' })
})

test('the app window hears each change of a state, and only the four states and the removal exist', async ({ electronApp, window }) => {
  await expect(window.getByRole('main')).toBeVisible()
  const events = await eventsIn(window)
  const servers = serversOf(electronApp)
  const id = await createServer(electronApp, 'counter', COUNTER_SERVER)
  const { version } = await approve(electronApp, id)
  process.kill((await serverWindows(electronApp))[0]!.pid, 'SIGKILL')
  await expect.poll(async () => (await serverWindows(electronApp)).length).toBe(0)
  expect(await inService(electronApp, 'read', id)).toMatchObject({ ok: true, value: { state: 'stopped', reason: 'The server stopped.' } })
  // The read did not start it. The next call does.
  expect(await serverWindows(electronApp)).toEqual([])
  expect(await servers.call(id, 'add', { by: 1 })).toEqual({ ok: true, value: { count: 1 } })
  await update(electronApp, id, { code: 'nothing()' })
  await inService(electronApp, 'remove', id)

  await expect.poll(events).toEqual([
    { id, version, state: 'needs-approval' },
    { id, version, state: 'running' },
    { id, version, state: 'stopped', reason: 'The server stopped.' },
    { id, version, state: 'running' },
    { id, version: expect.not.stringMatching(version), state: 'error', cause: 'program', reason: expect.stringMatching(/^Uncaught ReferenceError: nothing is not defined/) },
    { id, state: 'removed' }
  ])
})

test('an update restarts the server when the approval stays, and stops it when the approval ends', async ({ electronApp, window, userDataDir }) => {
  await expect(window.getByRole('main')).toBeVisible()
  const servers = serversOf(electronApp)
  await servers.start('notes', NOTES_SERVER)
  await servers.call('notes', 'write', { key: 'a', value: 1 })
  const { pid } = (await serverWindows(electronApp))[0]!

  const refused = await agentTool(electronApp, 'server_update', { id: 'notes', code: 'const a = ;' })
  expect(refused).toMatchObject({ failed: true })
  expect(processRuns(pid)).toBe(true)

  const next = NOTES_SERVER.replace('ultra.storage.list()', `ultra.storage.list().then((keys) => ['new', ...keys])`)
  expect(await update(electronApp, 'notes', { code: next })).toMatchObject({ result: 'updated', state: 'running' })
  await expect.poll(() => processRuns(pid)).toBe(false)
  expect(await servers.call('notes', 'keys')).toEqual({ ok: true, value: ['new', 'a'] })

  const more = `${next}\nultra.addTool('drop', () => 1)`
  expect(await update(electronApp, 'notes', { code: more, tools: toolsIn(more) })).toMatchObject({ result: 'updated', state: 'needs-approval' })
  expect(await serverWindows(electronApp)).toEqual([])
  expect(await servers.call('notes', 'keys')).toEqual({ ok: false, message: 'The user did not approve this server yet.' })
  expect(await readdir(join(userDataDir, 'servers', 'notes'))).not.toContain('approval.json')
  await approve(electronApp, 'notes')
  expect(await servers.call('notes', 'keys')).toEqual({ ok: true, value: ['new', 'a'] })
})

test('the data of a server goes to a file, into another server, and back to the snapshot', async ({ electronApp, window, userDataDir }) => {
  await expect(window.getByRole('main')).toBeVisible()
  const servers = serversOf(electronApp)
  // This program reads its storage once, as a program with a cache does.
  const cached = `const all = ultra.storage.list()\n${NOTES_SERVER}\nultra.addTool('cached', () => all)`
  await servers.start('first', NOTES_SERVER)
  await servers.start('second', cached)
  await servers.call('first', 'write', { key: 'note', value: { title: 'a' } })
  await servers.call('second', 'write', { key: 'old', value: 1 })
  const path = join(userDataDir, 'export.json')

  expect(await inService(electronApp, 'exportData', 'first', path)).toEqual({ ok: true, value: undefined })
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ format: 'ultra-desktop-local-server-storage-1', entries: { note: '{"title":"a"}' } })
  expect(await inService(electronApp, 'importData', 'second', path)).toMatchObject({ ok: true, value: { state: 'running' } })
  expect(await servers.call('second', 'cached')).toEqual({ ok: true, value: ['note'] })
  expect(await servers.call('second', 'read', { key: 'note' })).toEqual({ ok: true, value: { value: { title: 'a' } } })

  await writeFile(path, '{"note":"1"}')
  expect(await inService(electronApp, 'importData', 'second', path)).toEqual({ ok: false, error: { kind: 'file', problem: expect.stringContaining('wrong format') } })
  expect(await servers.call('second', 'keys')).toEqual({ ok: true, value: ['note'] })

  await update(electronApp, 'second', { code: `${cached}\n// 2` })
  await servers.call('second', 'write', { key: 'note', value: 'lost by the new code' })
  await servers.call('second', 'write', { key: 'more', value: 1 })
  expect(await inService(electronApp, 'restoreData', 'second')).toMatchObject({ ok: true, value: { state: 'running' } })
  expect(await servers.call('second', 'cached')).toEqual({ ok: true, value: ['note'] })
  expect(await servers.call('second', 'read', { key: 'note' })).toEqual({ ok: true, value: { value: { title: 'a' } } })
})

test('a removed server stops, also in a call, and leaves no file', async ({ electronApp, window, userDataDir }) => {
  await expect(window.getByRole('main')).toBeVisible()
  const servers = serversOf(electronApp)
  await servers.start('first', `ultra.addTool('wait', () => new Promise(() => {}))`)
  const { pid } = (await serverWindows(electronApp))[0]!
  await servers.start('second', COUNTER_SERVER)
  const pending = servers.call('first', 'wait')
  await window.waitForTimeout(300)

  const began = Date.now()
  expect(await inService(electronApp, 'remove', 'first')).toEqual({ ok: true, value: undefined })

  expect(await pending).toEqual({ ok: false, message: 'The user removed the server.' })
  expect(Date.now() - began).toBeLessThan(5_000)
  await expect.poll(() => processRuns(pid)).toBe(false)
  expect(await readdir(join(userDataDir, 'servers'))).toEqual(['second'])
  expect(await servers.call('first', 'add', { by: 1 })).toEqual({ ok: false, message: 'not-found' })
  expect(await servers.call('second', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 1 } })
})

test('all servers end when the app quits', async ({ electronApp, window, userDataDir }) => {
  await expect(window.getByRole('main')).toBeVisible()
  const servers = serversOf(electronApp)
  const ids = Array.from({ length: 10 }, (_, i) => `server-${i}`)
  await Promise.all(ids.map((id) => servers.start(id, NOTES_SERVER)))
  const pids = (await serverWindows(electronApp)).map(({ pid }) => pid)
  expect(new Set(pids).size).toBe(10)
  await Promise.all(ids.map((id) => servers.call(id, 'write', { key: 'id', value: id })))

  const exited = new Promise((resolve) => electronApp.process().once('exit', resolve))
  const began = Date.now()
  await electronApp.evaluate(({ app }) => void setTimeout(() => app.quit()))
  expect(await exited).toBe(0)
  console.log(JSON.stringify({ quitWithTenServersMs: Date.now() - began }))

  expect(Date.now() - began).toBeLessThan(3_000)
  await expect.poll(() => pids.filter(processRuns)).toEqual([])
  for (const id of ids) expect(JSON.parse(await readFile(join(userDataDir, 'servers', id, 'storage.json'), 'utf8'))).toEqual({ id: JSON.stringify(id) })
})
