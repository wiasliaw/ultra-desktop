import { readFile } from 'node:fs/promises'
import { panelOf } from './artifact-helpers'
import { connectionAttempts, withListeners } from './connection-probe'
import { addConnector, approveAuthorizationInBrowser, expect, noteTools, readyClaude, send, test } from './fixtures'
import { COUNTER_SERVER, processRuns, serversOf, serverWindows } from './server-helpers'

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
  expect(await servers.call('counter', 'drop')).toEqual({ ok: false, message: 'This server has no tool drop.' })
  expect(await servers.call('counter', 'return_page')).toMatchObject({ ok: false, message: expect.stringContaining('circular') })
  expect(await servers.call('counter', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 6 } })
  expect(await servers.call('unknown', 'add')).toEqual({ ok: false, message: 'No server has the id unknown.' })
  expect(await servers.start('counter', COUNTER_SERVER)).toEqual({ ok: false, message: 'The server counter already exists.' })
})

test('a program that does not run says why and leaves no window', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  expect(await servers.start('typo', 'const a = 1\nconst b = ;')).toEqual({ ok: false, message: "Uncaught SyntaxError: Unexpected token ';' (line 2)" })
  expect(await servers.start('throws', 'const a = 1\n\na.b.c()')).toMatchObject({ ok: false, message: expect.stringMatching(/^Uncaught TypeError: .* \(line 3\)$/) })
  expect(await serverWindows(electronApp)).toEqual([])
})

test('a server reaches no network destination in the 14 ways of the artifact test', async ({ electronApp, window }, testInfo) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  const logPath = testInfo.outputPath('net-log.json')
  await electronApp.evaluate(({ session }, path) => session.defaultSession.netLog.startLogging(path, { captureMode: 'default' }), logPath)

  await withListeners(async (listeners) => {
    const { httpHits, udpHits } = listeners
    const started = await servers.start(
      'probe',
      `${connectionAttempts(listeners)}
      const hint = (rel) => document.head.append(Object.assign(document.createElement('link'), { rel, href: 'https://' + ['server', 'lookup', rel].join('-') + '.invalid/' }))
      let done = false
      attemptConnections().then(async () => {
        hint('dns-prefetch')
        hint('preconnect')
        await new Promise((resolve) => setTimeout(resolve, 1500))
        done = true
      })
      ultra.addTool('report', () => ({ done, report }))`
    )
    expect(started).toEqual({ ok: true })
    await expect.poll(() => servers.call('probe', 'report'), { timeout: 30_000 }).toMatchObject({ value: { done: true } })
    const { report } = ((await servers.call('probe', 'report')) as { value: { report: Record<string, string> } }).value

    expect(httpHits).toEqual(['GET /control'])
    expect(udpHits).toEqual(['control'])
    // A frame and a worker start, and a beacon is queued, but none of them reaches the listener.
    expect(Object.keys(report)).toHaveLength(14)
    for (const name of ['fetch', 'fetch-no-cors', 'xhr', 'websocket', 'event-source', 'image', 'script', 'stylesheet', 'prefetch']) {
      expect(report[name], name).toMatch(/^blocked/)
    }
    expect(report.popup).toBe('refused')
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

test('a server reads no token and gets no API of Node.js, Electron or the app page', async ({ electronApp, window, agent, startMcpServer }) => {
  const servers = serversOf(electronApp)
  const notes = await startMcpServer({ name: 'notes', title: 'Notes', tools: noteTools([{ id: 1, title: 'Buy milk' }]) })
  await approveAuthorizationInBrowser(electronApp)
  await addConnector(window, notes.mcpUrl)
  await expect(window.getByRole('list', { name: 'Connectors' })).toContainText('Connected')
  // A chat turn makes the endpoint of the gateway exist, with its bearer token.
  await agent.script([{ type: 'say', text: 'Hello.' }, { type: 'end' }])
  await send(window, 'Hi')
  await expect(window.getByRole('log', { name: 'Conversation' }).getByText('Hello.')).toBeVisible()

  await servers.start(
    'probe',
    attemptsServer({
      node: '[typeof require, typeof process, typeof module, typeof global, typeof Buffer].join()',
      electron: `[typeof electron, typeof ipcRenderer, typeof window.electron, typeof window.contextBridge].join()`,
      'own-api': 'Object.keys(window.ultra).sort().join()',
      'other-page': '[window.parent === window, window.top === window, window.opener, window.length].join()',
      file: `fetch('file:///etc/hosts').then((response) => response.text())`,
      cookie: 'document.cookie',
      'local-storage': 'JSON.stringify(localStorage)',
      'session-storage': 'JSON.stringify(sessionStorage)',
      'indexed-db': 'indexedDB.databases().then(JSON.stringify)',
      globals: `JSON.stringify(Object.getOwnPropertyNames(window).map((name) => { try { return [name, String(window[name])] } catch { return name } }))`,
      page: 'location.href + document.referrer + document.documentElement.outerHTML + JSON.stringify(performance.getEntries())'
    })
  )
  const report = await tryAll(servers, 'probe')

  expect(report.node).toBe('undefined,undefined,undefined,undefined,undefined')
  expect(report.electron).toBe('undefined,undefined,undefined,undefined')
  expect(report['own-api']).toBe('addTool,loadResult,runTool')
  expect(report['other-page']).toBe('true,true,,0')
  for (const name of ['file', 'cookie', 'local-storage', 'session-storage', 'indexed-db']) expect(report[name], name).toMatch(/^blocked/)

  const tokens = notes.tokenResponses.flatMap((response) => [response.access_token, response.refresh_token])
  const endpoints = (await agent.log()).flatMap((entry) => (entry.type === 'newSession' ? entry.mcpServers.map((server) => server.url ?? '') : []))
  expect(tokens.length).toBeGreaterThan(0)
  expect(endpoints.length).toBeGreaterThan(0)
  const reachable = JSON.stringify(report)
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
  const atStart = servers.start('stuck', 'for (;;);')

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

test('a server that ends its own page starts again at the next call', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start('counter', COUNTER_SERVER)
  await servers.call('counter', 'close_page')
  await expect.poll(async () => (await serverWindows(electronApp)).length).toBe(0)
  expect(await servers.call('counter', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 1 } })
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

test('a program that replaces the kit fails its own call and nothing else', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start('forger', `window.ultra = { loadResult: () => ({ ok: true }), runTool: () => ({ ok: 'yes', value: 1 }) }`)
  expect(await servers.call('forger', 'anything')).toEqual({ ok: false, message: 'The server stopped.' })
  expect(await serverWindows(electronApp)).toEqual([])
})

test('a server cannot read the data of another server', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start(
    'writer',
    `const secret = 'the secret of the writer'
    window.name = secret
    window.shared = secret
    const channel = new BroadcastChannel('shared')
    const echo = new BroadcastChannel('shared')
    let echoed
    echo.onmessage = (event) => { echoed = event.data }
    ultra.addTool('write', async () => {
      const writes = [
        () => { document.cookie = 'shared=' + secret },
        () => localStorage.setItem('shared', secret),
        () => sessionStorage.setItem('shared', secret),
        () => caches.open('shared').then((cache) => cache.put('https://shared.invalid/', new Response(secret))),
        () => indexedDB.open('shared'),
        () => navigator.storage.getDirectory().then((directory) => directory.getFileHandle('shared', { create: true })),
        () => navigator.locks.request(secret, () => new Promise(() => {}))
      ]
      for (const write of writes) { try { await Promise.race([write(), new Promise((resolve) => setTimeout(resolve, 200))]) } catch {} }
    })
    ultra.addTool('broadcast', () => { channel.postMessage(secret); window.postMessage(secret, '*') })
    ultra.addTool('echoed', () => echoed)`
  )
  await servers.start(
    'reader',
    `const heard = []
    new BroadcastChannel('shared').onmessage = (event) => heard.push(event.data)
    window.addEventListener('message', (event) => heard.push(event.data))
    ${attemptsServer({
      name: 'window.name + typeof window.shared',
      heard: 'heard.length',
      cookie: 'document.cookie',
      'local-storage': `localStorage.getItem('shared')`,
      'session-storage': `sessionStorage.getItem('shared')`,
      caches: `caches.match('https://shared.invalid/').then((response) => response.text())`,
      'indexed-db': 'indexedDB.databases().then(JSON.stringify)',
      files: `navigator.storage.getDirectory().then((directory) => directory.getFileHandle('shared')).then((handle) => handle.name)`,
      locks: 'navigator.locks.query().then(JSON.stringify)',
      page: `fetch('server://page/').then((response) => response.text())`,
      window: `window.open('', 'the secret of the writer')`
    })}`
  )
  expect(await servers.call('writer', 'write')).toMatchObject({ ok: true })
  expect(await servers.call('writer', 'broadcast')).toMatchObject({ ok: true })
  await expect.poll(() => servers.call('writer', 'echoed')).toMatchObject({ value: 'the secret of the writer' })

  const report = await tryAll(servers, 'reader')
  expect(report).toMatchObject({ name: 'undefined', heard: '0', window: 'null' })
  for (const name of ['cookie', 'local-storage', 'session-storage', 'caches', 'indexed-db', 'files', 'locks', 'page']) {
    expect(report[name], name).toMatch(/^blocked/)
  }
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
