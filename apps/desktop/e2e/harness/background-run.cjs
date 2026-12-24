// Loaded with `electron -r` into the real app, without Playwright: Playwright
// starts an app with the switches that turn background throttling off.
const { app, BrowserWindow } = require('electron')
const { execFileSync } = require('node:child_process')
const { createRequire } = require('node:module')

const TEN_TIMERS = `async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 10))
  return 'waited'
}`
const PROGRAM = `
ultra.addTool('echo', ({ text }) => text)
ultra.addTool('ten_timers', ${TEN_TIMERS})`

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function run() {
  await app.whenReady()
  while (BrowserWindow.getAllWindows().length === 0) await pause(20)
  const [window] = BrowserWindow.getAllWindows()
  if (window.webContents.isLoading()) await new Promise((resolve) => window.webContents.once('did-stop-loading', resolve))
  const { servers } = createRequire(`${app.getAppPath()}/`)('./out/main/index.js')

  const timed = async (id, tool, args) => {
    const began = performance.now()
    const result = await servers.call(id, tool, args)
    return { ms: Math.round((performance.now() - began) * 10) / 10, result }
  }
  const measure = async (id) => {
    const calls = { echo: [], ten_timers: [] }
    for (let round = 0; round < 5; round++) {
      calls.echo.push(await timed(id, 'echo', { text: 'hello' }))
      calls.ten_timers.push(await timed(id, 'ten_timers', {}))
    }
    return calls
  }
  const state = () => ({ minimized: window.isMinimized(), focused: window.isFocused() })

  await servers.start('plain', PROGRAM)
  // Chromium counts the page of a window that was never shown as visible. A
  // window that was shown once and is hidden again has a page that counts as
  // hidden. Only such a page, and a Worker in it, depends on the throttling setting.
  await servers.start('hidden-again', PROGRAM)
  const [hiddenAgain] = BrowserWindow.getAllWindows().filter((candidate) => candidate !== window).sort((a, b) => b.id - a.id)
  // The controls are a page of the same kind that keeps the default setting, and a Worker in it.
  const control = new BrowserWindow({ show: false })
  await control.loadURL('data:text/html,control')
  const inControlPage = () => control.webContents.executeJavaScript(`(${TEN_TIMERS})()`)
  const inControlWorker = () =>
    control.webContents.executeJavaScript(`new Promise((resolve) => {
      globalThis.worker ??= new Worker(URL.createObjectURL(new Blob([${JSON.stringify(`onmessage = () => (${TEN_TIMERS})().then(postMessage)`)}])))
      worker.onmessage = resolve
      worker.postMessage('start')
    }).then(() => 0)`)
  await inControlWorker()
  for (const shown of [hiddenAgain, control]) {
    shown.showInactive()
    await pause(300)
    shown.hide()
  }

  const before = { plain: await measure('plain'), 'hidden-again': await measure('hidden-again') }
  window.minimize()
  await pause(1_000)
  execFileSync('open', ['-a', 'Finder'])
  await pause(1_000)
  const atStart = state()
  const waitBegan = performance.now()
  await pause(Number(process.env.BACKGROUND_WAIT_MS))
  const waitedMs = Math.round(performance.now() - waitBegan)
  const after = { plain: await measure('plain'), 'hidden-again': await measure('hidden-again') }
  const msOf = async (work) => {
    const began = performance.now()
    await Promise.race([work(), pause(15_000)])
    return Math.round(performance.now() - began)
  }
  const control10Timers = { worker: await msOf(inControlWorker), page: await msOf(inControlPage) }
  return { control10Timers, waitedMs, window: { atStart, atEnd: state() }, before, after }
}

run()
  .then(
    (result) => console.log(`RESULT ${JSON.stringify(result)}`),
    (error) => console.log(`RESULT ${JSON.stringify({ error: String(error.stack) })}`)
  )
  .finally(() => app.exit())
