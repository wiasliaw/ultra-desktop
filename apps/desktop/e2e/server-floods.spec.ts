import type { ElectronApplication } from '@playwright/test'
import { expect, readyClaude, test } from './fixtures'
import { COUNTER_SERVER, inServerPage, limitAppMemory, processRuns, serversOf, serverWindows } from './server-helpers'

// A program that sends messages to the main process in a loop fills the queue
// there faster than the main process works through it. The time limit of a call
// is then late, and the app window stops. docs/decisions/server-runtime.md has
// the loops that did this and the memory that each one took.
test.use({ claude: readyClaude })

test.beforeEach(({ electronApp }) => limitAppMemory(electronApp))

const mainProcessMb = (app: ElectronApplication) => app.evaluate(() => process.memoryUsage.rss() / 1024 / 1024)

// Each one grew the main process or stopped the app window when a program could do it. `i` counts the turns.
const FLOODS = {
  'the console': `console.log('line ' + i)`,
  'uncaught errors': `for (let k = 0; k < 1000; k++) setTimeout(() => { throw new Error('timer ' + i + k) })
    try { for (let k = 0; k < 1000; k++) reportError(new Error('reported ' + i + k)) } catch {}
    await new Promise((resolve) => setTimeout(resolve))`,
  rejections: `for (let k = 0; k < 1000; k++) Promise.reject(new Error('rejection ' + i + k))
    await new Promise((resolve) => setTimeout(resolve))`,
  blobs: `new Blob([String(i)])`,
  'blob addresses': `URL.createObjectURL(new Blob(['x']))`,
  'broadcast channels': `new BroadcastChannel('flood ' + i).postMessage('x')`,
  'nested workers': `new Worker(URL.createObjectURL(new Blob([''])))`,
  'permission queries': `navigator.permissions.query({ name: 'notifications' }).catch(() => {})`,
  'media queries': `navigator.mediaCapabilities.decodingInfo({ type: 'file', video: { contentType: 'video/mp4; codecs=avc1.42E01E', width: 100, height: 100, bitrate: 1000, framerate: 30 } }).catch(() => {})`,
  'video decoders': `new VideoDecoder({ output() {}, error() {} }).configure({ codec: 'avc1.42E01E' })`,
  'the title': `document.title = 'title ' + i`,
  'the text of a title element': `globalThis.text ??= document.head.appendChild(document.createElement('title')).appendChild(new Text(''))
    text.data = 'title ' + i`,
  'window moves': `window.moveTo(i % 500, 0)`,
  'window sizes': `window.resizeTo(300 + (i % 500), 300)`,
  popups: `window.open('about:blank')`,
  reloads: `location.reload()`,
  'form submits': `globalThis.form ??= document.documentElement.appendChild(Object.assign(document.createElement('form'), { action: 'https://x.invalid/' }))
    form.submit()`,
  'links to a new window': `Object.assign(document.createElement('a'), { href: 'https://x.invalid/', target: '_blank' }).click()`,
  'child frames': `document.documentElement.append(document.createElement('iframe'))`,
  dialogs: `confirm('x')`,
  'print requests': `print()`,
  'name lookups': `document.head.append(Object.assign(document.createElement('link'), { rel: 'dns-prefetch', href: 'https://x' + i + '.invalid/' }))`,
  vibration: `navigator.vibrate(1)`,
  'full screen requests': `document.documentElement.requestFullscreen().catch(() => {})`,
  'pointer lock requests': `document.documentElement.requestPointerLock()?.catch(() => {})`,
  'camera requests': `navigator.mediaDevices.getUserMedia({ video: true }).catch(() => {})`
}

for (const [name, body] of Object.entries(FLOODS)) {
  test(`a loop over ${name} does not flood the main process`, async ({ electronApp, window }) => {
    const servers = serversOf(electronApp)
    await expect(window.getByRole('main')).toBeVisible()
    await servers.start(
      'looper',
      `ultra.addTool('loop', async () => {
        const end = Date.now() + 1000
        let i = 0
        while (Date.now() < end) { i++; try { ${body} } catch {} }
        return i
      })`
    )
    await electronApp.evaluate(({ BrowserWindow, session }) => {
      const { webContents } = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.session !== session.defaultSession)!
      const messages: string[] = []
      webContents.on('console-message', ({ message }) => messages.push(message))
      Object.assign(globalThis, { messages })
    })
    const before = await mainProcessMb(electronApp)
    const began = Date.now()
    const result = await servers.call('looper', 'loop')
    expect(result).toEqual({ ok: true, value: expect.any(Number) })
    expect((result as { value: number }).value).toBeGreaterThan(10)
    expect(await window.evaluate(async () => (await self.ultra.artifacts.list()).length)).toBe(0)
    expect(Date.now() - began).toBeLessThan(2_000)
    expect((await mainProcessMb(electronApp)) - before).toBeLessThan(30)
    expect(await electronApp.evaluate(() => (globalThis as unknown as { messages: string[] }).messages.length)).toBe(0)
  })
}

test('a program that fills its memory ends at the limit, and the next call succeeds', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  const tooMuch = { ok: false, message: 'The server used more than 512 MB of memory.' }
  await servers.start(
    'hoarder',
    `ultra.addTool('fill', () => { const kept = []; for (;;) kept.push(new Uint8Array(1_000_000).fill(1)) })
    ultra.addTool('import', () => { for (let i = 0; ; i++) import('https://x.invalid/' + i) })
    ultra.addTool('ok', () => 'ok')`
  )
  for (const tool of ['fill', 'import']) {
    expect(await servers.call('hoarder', tool), tool).toEqual(tooMuch)
    expect(await servers.call('hoarder', 'ok'), tool).toEqual({ ok: true, value: 'ok' })
  }
})

// The next two tests start in the page and not in the program, because no
// program that we know reaches the main process. They stand for a way that we
// do not know.
test('the watchdog ends a server that fills the memory of the main process', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start('counter', COUNTER_SERVER)
  const [server] = await serverWindows(electronApp)
  const before = await mainProcessMb(electronApp)
  inServerPage(electronApp, `for (;;) new Blob(['x'])`).catch(() => undefined)
  await expect.poll(() => processRuns(server!.pid), { timeout: 8_000 }).toBe(false)
  expect((await mainProcessMb(electronApp)) - before).toBeLessThan(700)
  await expect.poll(async () => (await serverWindows(electronApp)).length).toBe(0)
  expect(await servers.call('counter', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 1 } })
})

test('a server that starts after the watchdog ended the others stays, while the main process still holds the memory', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start('counter', COUNTER_SERVER)
  const [server] = await serverWindows(electronApp)
  // The watchdog compares with the memory that it saw before.
  await new Promise((resolve) => setTimeout(resolve, 1_000))
  await electronApp.evaluate(() => {
    Object.assign(globalThis, { held: Buffer.alloc(400 * 1024 * 1024, 1) })
  })
  await expect.poll(async () => (await serverWindows(electronApp)).map(({ pid }) => pid)).not.toContain(server!.pid)
  expect(await servers.call('counter', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 1 } })
  await new Promise((resolve) => setTimeout(resolve, 1_000))
  expect(await servers.call('counter', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 2 } })
})

test('the watchdog ends a server while the main thread is blocked', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start('counter', COUNTER_SERVER)
  const [server] = await serverWindows(electronApp)
  const block = (ms: number) =>
    electronApp.evaluate((_electron, duration) => {
      const end = Date.now() + duration
      while (Date.now() < end);
    }, ms)

  await block(2_000)
  expect(processRuns(server!.pid)).toBe(true)

  let released = false
  const blocked = block(9_000).then(() => (released = true))
  await expect.poll(() => processRuns(server!.pid), { timeout: 8_500 }).toBe(false)
  expect(released).toBe(false)
  await blocked
  await expect.poll(async () => (await serverWindows(electronApp)).length).toBe(0)
  expect(await servers.call('counter', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 1 } })
})
