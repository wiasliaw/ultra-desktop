import { readFile } from 'node:fs/promises'
import { panelOf } from './artifact-helpers'
import { connectionAttempts, withListeners } from './connection-probe'
import { addConnector, approveAuthorizationInBrowser, expect, noteTools, readyClaude, send, test } from './fixtures'
import { agentTool, approve, COUNTER_SERVER, createServer, inServerPage, processRuns, serversOf, serverWindows, storeCode, toolsIn } from './server-helpers'

test.use({ claude: readyClaude })

test('the main process calls a tool of a server that the user does not see, while no artifact is open', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  expect(await servers.start('counter', COUNTER_SERVER)).toEqual({ ok: true })

  expect(await servers.call('counter', 'add', { by: 2 })).toEqual({ ok: true, value: { count: 2 } })
  expect(await servers.call('counter', 'add', { by: 3 })).toEqual({ ok: true, value: { count: 5 } })
  await expect(panelOf(window)).toHaveCount(0)
  expect((await serverWindows(electronApp)).map(({ visible }) => visible)).toEqual([false])

  expect(await servers.call('counter', 'fail')).toEqual({ ok: false, message: 'The counter is broken.' })
  expect(await servers.call('counter', 'fail_long')).toEqual({ ok: false, message: 'x'.repeat(1_000) })
  expect(await servers.call('counter', 'drop')).toEqual({ ok: false, message: expect.stringMatching(/^This server has no tool drop\. Its tools: add, fail, /) })
  expect(await servers.call('counter', 'return_circle')).toMatchObject({ ok: false, message: expect.stringContaining('circular') })
  for (const tool of ['throw_bare', 'throw_odd']) expect(await servers.call('counter', tool)).toEqual({ ok: false, message: expect.any(String) })
  expect(await servers.call('counter', 'return_text', { length: 1_000_000 })).toEqual({ ok: true, value: 'x'.repeat(1_000_000) })
  expect(await servers.call('counter', 'return_text', { length: 5_000_000 })).toEqual({ ok: false, message: 'The answer is longer than 5,000,000 characters.' })
  expect(await servers.call('counter', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 6 } })
})

test('a program that does not run says why, leaves no window, and runs after an update', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  const id = await createServer(electronApp, 'counter', `const a = 1\n\na.b.c()\n${COUNTER_SERVER}`)
  const reason = expect.stringMatching(/^Uncaught TypeError: .* \(line 3\)$/)
  expect(await approve(electronApp, id)).toMatchObject({ state: 'error', reason })
  expect(await serverWindows(electronApp)).toEqual([])
  expect(await servers.call(id, 'add', { by: 1 })).toEqual({ ok: false, message: expect.stringMatching(/^The server did not start\. Uncaught TypeError: /) })
  expect(await serverWindows(electronApp)).toEqual([])

  const updated = await agentTool(electronApp, 'server_update', { id, code: `throw new Error('Still broken.')\n${COUNTER_SERVER}` })
  expect(JSON.parse(updated.text)).toMatchObject({ result: 'updated', state: 'error', reason: 'Uncaught Error: Still broken. (line 1)' })
  expect(JSON.parse((await agentTool(electronApp, 'server_update', { id, code: COUNTER_SERVER })).text)).toMatchObject({ result: 'updated', state: 'running' })
  expect(await servers.call(id, 'add', { by: 1 })).toEqual({ ok: true, value: { count: 1 } })
})

test('a server reaches no network destination in the 14 ways of the artifact test', async ({ electronApp, window }, testInfo) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  const logPath = testInfo.outputPath('net-log.json')
  await electronApp.evaluate(({ session }, path) => session.defaultSession.netLog.startLogging(path, { captureMode: 'default' }), logPath)

  await withListeners(async (listeners) => {
    const { httpHits, udpHits } = listeners
    const hints = `for (const rel of ['dns-prefetch', 'preconnect']) {
      try { document.head.append(Object.assign(document.createElement('link'), { rel, href: 'https://server-lookup-' + rel + '.invalid/' })) } catch {}
    }`
    const started = await servers.start(
      'probe',
      `${connectionAttempts(listeners)}
      ${hints}
      ultra.addTool('attempt_connections', async () => { await attemptConnections(); return report })`
    )
    expect(started).toEqual({ ok: true })
    const { value } = (await servers.call('probe', 'attempt_connections')) as { value: Record<string, string> }
    expect(Object.keys(value)).toHaveLength(14)
    for (const [name, result] of Object.entries(value)) expect(result, name).toBe('blocked: ReferenceError')

    // The page around the program has the API of a browser, and it reaches nothing either.
    const report = (await inServerPage(
      electronApp,
      `(async () => {
        ${connectionAttempts(listeners)}
        ${hints}
        await attemptConnections()
        await new Promise((resolve) => setTimeout(resolve, 1500))
        return report
      })()`
    )) as Record<string, string>
    // A frame and a worker start, and a beacon is queued, but none of them reaches the listener.
    expect(Object.keys(report)).toHaveLength(14)
    for (const name of ['fetch', 'fetch-no-cors', 'xhr', 'websocket', 'event-source', 'image', 'script', 'stylesheet', 'prefetch']) {
      expect(report[name], name).toMatch(/^blocked/)
    }
    expect(report.popup).toBe('refused')

    expect(httpHits).toEqual(['GET /control'])
    expect(udpHits).toEqual(['control'])
  })

  await electronApp.evaluate(({ session }) => session.defaultSession.netLog.stopLogging())
  const log = JSON.parse(await readFile(logPath, 'utf8')) as { events: { params?: unknown }[] }
  expect(log.events.length).toBeGreaterThan(0)
  expect(log.events.map((event) => JSON.stringify(event.params ?? {})).filter((params) => params.includes('server-lookup'))).toEqual([])
})

/** Tries each expression in the page of a server and reports what came back. */
const attemptsServer = (attempts: Record<string, string>): string => `
ultra.addTool('try_all', async () => {
  const report = {}
  const attempt = async (name, run) => {
    try { report[name] = String(await run()) } catch (error) { report[name] = 'blocked: ' + (error && error.name) }
  }
  ${Object.entries(attempts)
    .map(([name, expression]) => `await attempt(${JSON.stringify(name)}, () => ${expression})`)
    .join('\n  ')}
  return report
})`

const tryAll = async (servers: ReturnType<typeof serversOf>, id: string): Promise<Record<string, string>> => {
  const result = await servers.call(id, 'try_all')
  if (!result.ok) throw new Error(result.message)
  return result.value as Record<string, string>
}

test('a server reads no token and gets no API of Node.js, Electron or the app page', async ({ electronApp, window, agent, startMcpServer, userDataDir }) => {
  const servers = serversOf(electronApp)
  const notes = await startMcpServer({ name: 'notes', title: 'Notes', tools: noteTools([{ id: 1, title: 'Buy milk' }]) })
  await approveAuthorizationInBrowser(electronApp)
  await addConnector(window, notes.mcpUrl)
  await expect(window.getByRole('list', { name: 'Connectors' })).toContainText('Connected')
  // A chat turn makes the endpoint of the gateway exist, with its bearer token.
  await agent.script([{ type: 'say', text: 'Hello.' }, { type: 'end' }])
  await send(window, 'Hi')
  await expect(window.getByRole('log', { name: 'Conversation' }).getByText('Hello.')).toBeVisible()

  const probe = attemptsServer({
    node: '[typeof require, typeof process, typeof module, typeof global, typeof Buffer].join()',
    electron: `[typeof electron, typeof ipcRenderer, typeof contextBridge].join()`,
    'own-api': 'Object.keys(ultra).join()',
    page: '[typeof window, typeof self, typeof document, typeof parent, typeof location, typeof postMessage].join()',
    file: `fetch('file:///etc/hosts').then((response) => response.text())`,
    module: `import('file:///etc/hosts')`,
    'local-storage': 'JSON.stringify(localStorage)',
    'indexed-db': 'indexedDB.databases().then(JSON.stringify)',
    globals: `JSON.stringify(Reflect.ownKeys(globalThis).map((key) => { try { return [String(key), String(globalThis[key])] } catch { return String(key) } }))`
  })
  await storeCode(userDataDir, await createServer(electronApp, 'probe', '0', toolsIn(probe)), probe)
  expect(await approve(electronApp, 'probe')).toMatchObject({ state: 'running' })
  const report = await tryAll(servers, 'probe')

  expect(report.node).toBe('undefined,undefined,undefined,undefined,undefined')
  expect(report.electron).toBe('undefined,undefined,undefined')
  expect(report['own-api']).toBe('addTool,storage')
  expect(report.page).toBe('undefined,undefined,undefined,undefined,undefined,undefined')
  for (const name of ['file', 'module', 'local-storage', 'indexed-db']) expect(report[name], name).toMatch(/^blocked/)

  const tokens = notes.tokenResponses.flatMap((response) => [response.access_token, response.refresh_token])
  const endpoints = (await agent.log()).flatMap((entry) => (entry.type === 'newSession' ? entry.mcpServers.map((server) => server.url ?? '') : []))
  expect(tokens.length).toBeGreaterThan(0)
  expect(endpoints.length).toBeGreaterThan(0)
  const pageGlobals = await inServerPage(electronApp, `JSON.stringify(Object.getOwnPropertyNames(window).map((name) => { try { return [name, String(window[name])] } catch { return name } }))`)
  const reachable = JSON.stringify([report, pageGlobals])
  expect(reachable).toContain('server://page/')
  for (const secret of tokens) expect(reachable).not.toContain(secret)
  for (const url of endpoints) expect(reachable).not.toContain(new URL(url).host)
})

test('an endless loop fails the call within the time limit, the window stays usable, and the next call succeeds', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start('counter', COUNTER_SERVER)
  const pid = (await serverWindows(electronApp))[0]!.pid
  await servers.start('other', COUNTER_SERVER)
  await servers.call('counter', 'add', { by: 40 })

  const began = Date.now()
  const inTool = servers.call('counter', 'loop')
  const atStart = servers.start('stuck', `ultra.addTool('a', () => 1)\nfor (;;);`)

  const message = window.getByRole('textbox', { name: 'Message to the agent' })
  await message.fill('The window still takes text')
  await expect(message).toHaveValue('The window still takes text')
  await window.getByRole('button', { name: 'Hide sidebar' }).click()
  await window.getByRole('button', { name: 'Show sidebar' }).click()
  await expect(window.getByRole('complementary', { name: 'Sidebar' })).toBeVisible()
  expect(await servers.call('other', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 1 } })
  // All of this happened while the program looped.
  expect(Date.now() - began).toBeLessThan(9_000)
  expect(processRuns(pid)).toBe(true)

  const timedOut = { ok: false, message: 'The server did not answer within 10 seconds.' }
  expect(await inTool).toEqual(timedOut)
  expect(await atStart).toEqual(timedOut)
  expect(Date.now() - began).toBeLessThan(15_000)
  await expect.poll(() => processRuns(pid)).toBe(false)

  // The program starts again with empty memory.
  expect(await servers.call('counter', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 1 } })
  expect(await servers.call('other', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 2 } })
})

test('a call has 10 seconds for itself: the wait behind another call does not count, and a new start does', async ({ electronApp, window }) => {
  test.setTimeout(60_000)
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start('counter', `${COUNTER_SERVER}\nconst end = Date.now() + 5_000; while (Date.now() < end);`)
  await servers.call('counter', 'add', { by: 1 })
  const worked = { ok: true, value: 'worked' }
  expect(await Promise.all([servers.call('counter', 'work', { ms: 6_000 }), servers.call('counter', 'work', { ms: 6_000 })])).toEqual([worked, worked])
  expect(await servers.call('counter', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 2 } })

  // The next call starts the program again, so 5 and 6 seconds of work share one limit.
  process.kill((await serverWindows(electronApp))[0]!.pid, 'SIGKILL')
  await expect.poll(async () => (await serverWindows(electronApp)).length).toBe(0)
  const began = Date.now()
  expect(await servers.call('counter', 'work', { ms: 6_000 })).toEqual({ ok: false, message: 'The server did not answer within 10 seconds.' })
  expect(Date.now() - began).toBeLessThan(10_900)
})

test('a call fails at once when the process of its server dies, and the next call succeeds', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start('counter', COUNTER_SERVER)
  const pid = (await serverWindows(electronApp))[0]!.pid
  const began = Date.now()
  const pending = servers.call('counter', 'loop')
  setTimeout(() => process.kill(pid, 'SIGKILL'), 300)
  expect(await pending).toEqual({ ok: false, message: 'The server stopped.' })
  expect(Date.now() - began).toBeLessThan(5_000)
  expect(await servers.call('counter', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 1 } })

  // The process dies while no call waits: the page ends, and the next call finds a new one.
  process.kill((await serverWindows(electronApp))[0]!.pid, 'SIGKILL')
  await expect.poll(async () => (await serverWindows(electronApp)).length).toBe(0)
  expect(await servers.call('counter', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 1 } })
})

test('a page that gives a wrong answer fails its own call and nothing else', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start('counter', COUNTER_SERVER)
  for (const wrong of [`{ ok: 'yes', json: '1' }`, `{ ok: true }`, `{ ok: true, json: 1 }`]) {
    await inServerPage(electronApp, `window.call = () => (${wrong}); 0`)
    expect(await servers.call('counter', 'add', { by: 1 })).toEqual({ ok: false, message: 'The server stopped.' })
    expect(await serverWindows(electronApp)).toEqual([])
    expect(await servers.call('counter', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 1 } })
  }
})

test('a server cannot read the data of another server', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  const leave = `[
    () => { globalThis.shared = 'secret' },
    () => { Object.prototype.shared = 'secret' },
    () => new BroadcastChannel('shared').postMessage('secret'),
    () => localStorage.setItem('shared', 'secret'),
    () => indexedDB.open('secret'),
    () => caches.open('secret'),
    () => navigator.storage.getDirectory().then((directory) => directory.getFileHandle('secret', { create: true })),
    () => navigator.locks.request('secret', () => new Promise(() => {}))
  ]`
  await servers.start('writer', `ultra.addTool('leave', async () => {
    const results = []
    for (const write of ${leave}) { try { await write(); results.push('wrote') } catch (error) { results.push(error.name) } }
    return results
  })
  ultra.addTool('look', () => [typeof shared, typeof {}.shared])`)
  await servers.start('reader', `ultra.addTool('look', () => [typeof shared, typeof {}.shared])`)

  // Only the memory of the program takes the secret. No storage and no channel exists.
  expect(await servers.call('writer', 'leave')).toEqual({ ok: true, value: ['wrote', 'wrote', ...Array<string>(6).fill('ReferenceError')] })
  expect(await servers.call('writer', 'look')).toEqual({ ok: true, value: ['string', 'string'] })
  expect(await servers.call('reader', 'look')).toEqual({ ok: true, value: ['undefined', 'undefined'] })
})

test('two servers share no process and no session', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start('first', COUNTER_SERVER)
  await servers.start('second', COUNTER_SERVER)
  expect(new Set((await serverWindows(electronApp)).map(({ pid }) => pid)).size).toBe(2)
  const sessions = await electronApp.evaluate(({ BrowserWindow }) => new Set(BrowserWindow.getAllWindows().map((shown) => shown.webContents.session)).size)
  expect(sessions).toBe(3)
})

test('a server keeps its memory when the app page reloads', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start('counter', COUNTER_SERVER)
  await servers.call('counter', 'add', { by: 7 })
  await window.evaluate(() => Object.assign(self, { beforeReload: true }))
  await window.reload()
  expect(await window.evaluate(() => 'beforeReload' in self)).toBe(false)
  await expect(window.getByRole('main')).toBeVisible()
  expect(await servers.call('counter', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 8 } })
})
