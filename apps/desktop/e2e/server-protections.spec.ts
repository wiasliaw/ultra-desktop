import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { expect, readyClaude, send, test } from './fixtures'
import { COUNTER_SERVER, inServerPage, processRuns, serversOf, serverWindows } from './server-helpers'

// Each test here stops one protection from breaking without a failing test.
// Several protections cover the same attack, so a test of the attack alone
// passes when one of them is gone.
test.use({ claude: readyClaude })

test('a program gets the language, timers and nothing else of a Worker', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start(
    'probe',
    `ultra.addTool('look', () => {
      const names = []
      for (let target = globalThis; target !== Object.prototype; target = Object.getPrototypeOf(target)) names.push(...Reflect.ownKeys(target).map(String))
      const kinds = [() => {}, async () => {}, function* () {}, async function* () {}]
      const evaluated = [() => eval('1'), () => setTimeout('1'), ...kinds.map((kind) => () => kind.constructor('return 1')())].map((run) => { try { return run() } catch (error) { return error.name } })
      return { names, evaluated, url: Object.getOwnPropertyNames(URL) }
    })`
  )
  const { value } = (await servers.call('probe', 'look')) as { value: { names: string[]; evaluated: unknown[]; url: string[] } }
  // The main process runs the same version of V8, so an empty context there has the names of the language.
  const language = await electronApp.evaluate(() => process.getBuiltinModule('node:vm').runInNewContext('Object.getOwnPropertyNames(globalThis)') as string[])
  expect(value.names.filter((name) => !language.includes(name) || name === 'console').sort()).toEqual(
    [
      ...['PERSISTENT', 'TEMPORARY', 'TextDecoder', 'TextEncoder', 'URL', 'URLSearchParams', 'atob', 'btoa', 'clearInterval', 'clearTimeout', 'console'],
      ...['queueMicrotask', 'setInterval', 'setTimeout', 'structuredClone', 'ultra']
    ].sort()
  )
  expect(language.filter((name) => !value.names.includes(name)).sort()).toEqual(['Function', 'SharedArrayBuffer', 'WebAssembly', 'eval'])
  expect(value.url).not.toContain('createObjectURL')
  expect(value.evaluated).toEqual(['ReferenceError', 'TypeError', 'TypeError', 'TypeError', 'TypeError', 'TypeError'])
})

test('the page of a server allows no source, has no origin, and runs in the sandbox of the system', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start('counter', COUNTER_SERVER)
  expect(await inServerPage(electronApp, 'origin')).toBe('null')
  expect(await serverWindows(electronApp)).toMatchObject([{ visible: false, sandboxed: true }])

  const policy = await electronApp.evaluate(async ({ BrowserWindow, session }) => {
    const server = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.session !== session.defaultSession)!
    return (await server.webContents.session.fetch('server://page/')).headers.get('content-security-policy')
  })
  expect(policy).toBe("default-src 'none'; script-src 'unsafe-eval'; worker-src blob:; form-action 'none'; base-uri 'none'; sandbox allow-scripts")
})

test('the request filter, the dead proxy and the WebRTC policy cover the page of a server', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start('counter', COUNTER_SERVER)
  const hits: string[] = []
  const http = createServer((request, response) => {
    hits.push(String(request.url))
    response.end('reached')
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const target = `http://127.0.0.1:${(http.address() as AddressInfo).port}/from-the-session`
  try {
    await fetch(target)
    expect(hits).toHaveLength(1)
    const result = await electronApp.evaluate(async ({ BrowserWindow, session }, url) => {
      const { webContents } = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.session !== session.defaultSession)!
      return {
        // The request filter answers first, so its error code shows that it is in place.
        fetchError: await webContents.session.fetch(url).then(
          () => 'reached',
          (error: Error) => error.message
        ),
        proxy: await webContents.session.resolveProxy(url),
        webrtc: webContents.getWebRTCIPHandlingPolicy()
      }
    }, target)
    expect(result.fetchError).toContain('ERR_BLOCKED_BY_CLIENT')
    expect(result.proxy).toBe('PROXY 127.0.0.1:1')
    expect(result.webrtc).toBe('disable_non_proxied_udp')
    expect(hits).toHaveLength(1)
  } finally {
    http.close()
  }
})

test('the page of a server cannot leave, show anything to the user, save a file or get a permission', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start('counter', COUNTER_SERVER)
  await electronApp.evaluate(({ BrowserWindow, session }) => {
    const { webContents } = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.session !== session.defaultSession)!
    const downloads: string[] = []
    webContents.session.on('will-download', (event, item) => {
      event.preventDefault()
      downloads.push(item.getURL())
    })
    Object.assign(globalThis, { downloads })
  })
  const attempts = {
    reload: 'location.reload()',
    navigate: `location.href = 'data:text/html,left'`,
    'navigate-same': `location.href = 'server://page/'`,
    popup: `window.open('about:blank')`,
    focus: 'window.focus(), window.moveTo(0, 0), window.resizeTo(500, 500)',
    alert: `alert('Hello')`,
    confirm: `confirm('Hello')`,
    print: 'print()',
    download: `Object.assign(document.createElement('a'), { href: 'data:text/plain,saved', download: 'saved.txt' }).click()`,
    fullscreen: 'document.documentElement.requestFullscreen()',
    notify: 'Notification.requestPermission()',
    clipboard: 'navigator.clipboard.readText()',
    camera: `navigator.mediaDevices.getUserMedia({ video: true }).then(() => 'granted')`
  }
  const results: Record<string, unknown> = {}
  for (const [index, [name, attempt]] of Object.entries(attempts).entries()) {
    results[name] = await inServerPage(electronApp, `(async () => { try { return String(await (${attempt})) } catch (error) { return 'blocked: ' + error.name } })()`)
    await window.waitForTimeout(300)
    expect((await serverWindows(electronApp)).map(({ visible }) => visible), name).toEqual([false])
    // The count goes on, so the page is still the first one.
    expect(await servers.call('counter', 'add', { by: 1 }), name).toEqual({ ok: true, value: { count: index + 1 } })
  }
  expect(electronApp.windows()).toHaveLength(2)
  expect(await electronApp.evaluate(() => (globalThis as unknown as { downloads: string[] }).downloads)).toEqual([])
  expect(results).toMatchObject({ popup: 'null', confirm: 'false', notify: 'denied' })
  for (const name of ['fullscreen', 'clipboard', 'camera']) expect(results[name], name).toMatch(/^blocked/)
})

test('the app API refuses the page of a server and sends it nothing, even when that page has the IPC of Electron', async ({ electronApp, window, agent }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start('counter', COUNTER_SERVER)
  await electronApp.evaluate(({ BrowserWindow, session }, filePath) => {
    const { webContents } = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.session !== session.defaultSession)!
    webContents.session.registerPreloadScript({ type: 'frame', filePath })
  }, join(import.meta.dirname, 'harness', 'server-ipc-preload.cjs'))
  // The next page of the server gets the preload script.
  process.kill((await serverWindows(electronApp))[0]!.pid, 'SIGKILL')
  await expect.poll(async () => (await serverWindows(electronApp)).length).toBe(0)
  await servers.call('counter', 'add', { by: 1 })
  const heard = () => inServerPage(electronApp, 'stolen.heard()')
  expect(await heard()).toEqual([])

  for (const [channel, ...args] of [['connectors:list'], ['artifacts:list'], ['sessions:list'], ['sessions:create', 'From the server']]) {
    const answer = inServerPage(electronApp, `stolen.invoke(...${JSON.stringify([channel, ...args])}).then(() => 'answered', (error) => error.message)`)
    expect(await answer, channel).toContain('This API is only available to the app window')
  }

  await agent.script([{ type: 'say', text: 'Only for the user.' }, { type: 'end' }])
  await send(window, 'Hi')
  await expect(window.getByRole('log', { name: 'Conversation' }).getByText('Only for the user.')).toBeVisible()
  // The page does hear a message that the main process sends to it.
  await electronApp.evaluate(({ BrowserWindow, session }) => {
    BrowserWindow.getAllWindows()
      .find((candidate) => candidate.webContents.session !== session.defaultSession)!
      .webContents.send('sessions:event', 'control')
  })
  await expect.poll(heard).toEqual(['control'])
})

test('the app quits when the user closes the window, also while a server loops', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start('counter', COUNTER_SERVER)
  await servers.start('idle', COUNTER_SERVER)
  const pids = (await serverWindows(electronApp)).map(({ pid }) => pid)
  expect(pids).toHaveLength(2)
  servers.call('counter', 'loop').catch(() => undefined)

  const appProcess = electronApp.process()
  const exited = new Promise<number | null>((resolve) => appProcess.once('exit', resolve))
  await electronApp.evaluate(({ BrowserWindow, session }) => {
    const appWindow = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.session === session.defaultSession)!
    setTimeout(() => appWindow.close(), 50)
  })
  expect(await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve('still runs'), 5_000))])).toBe(0)
  await expect.poll(() => pids.filter(processRuns)).toEqual([])
})
