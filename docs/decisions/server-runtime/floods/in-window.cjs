// Loaded with `electron -r` into the built app by run.mjs. Opens a hidden window like the one of a server,
// runs the loop for 5 seconds in one of three places, ends the window, and waits until the app is free again.
const { app, BrowserWindow, session } = require('electron')

const { FORM, LOOP } = process.env
const SCRIPTS = FORM === 'frame' ? "'unsafe-inline' 'unsafe-eval'" : "'unsafe-eval'"
const POLICY = `default-src 'none'; script-src ${SCRIPTS}; worker-src blob:; frame-src data:; form-action 'none'; base-uri 'none'; sandbox allow-scripts`
const PROGRAM = `(async () => { let i = 0; const big = 'x'.repeat(1e6); ${LOOP} })()`
const START = {
  page: `(0, eval)(${JSON.stringify(PROGRAM)}).catch((error) => String(error))`,
  frame: `new Promise((resolve) => {
    addEventListener('message', ({ data }) => resolve(data))
    const frame = document.createElement('iframe')
    frame.sandbox = 'allow-scripts'
    frame.src = 'data:text/html,<!--frame-->' + encodeURIComponent('<script>' + ${JSON.stringify(PROGRAM)} + '.catch((error) => parent.postMessage(String(error), "*"))</script>')
    document.documentElement.append(frame)
  })`,
  worker: `new Promise((resolve) => {
    const kit = 'onmessage = ({ data }) => (0, eval)(data).catch((error) => postMessage(String(error)))'
    globalThis.worker = new Worker(URL.createObjectURL(new Blob([kit])))
    worker.onmessage = ({ data }) => resolve(data)
    worker.postMessage(${JSON.stringify(PROGRAM)})
  })`
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function run() {
  await app.whenReady()
  while (BrowserWindow.getAllWindows().length === 0) await pause(20)
  const [appWindow] = BrowserWindow.getAllWindows()
  await pause(1_500)

  const own = session.fromPartition('flood')
  let requests = 0
  let permissions = 0
  let consoleMessages = 0
  own.protocol.handle('server', () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html', 'content-security-policy': POLICY } }))
  const window = new BrowserWindow({ show: false, webPreferences: { session: own, backgroundThrottling: false } })
  const { webContents } = window
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  webContents.on('will-frame-navigate', (event) => event.url.startsWith('data:text/html,<!--frame-->') || event.preventDefault())
  webContents.on('console-message', () => consoleMessages++)
  await window.loadURL('server://page/')
  own.webRequest.onBeforeRequest(({ url }, respond) => {
    requests++
    respond({ cancel: !/^(server|data|blob|about):/.test(url) })
  })
  own.setPermissionRequestHandler((_contents, _permission, respond) => {
    permissions++
    respond(false)
  })
  own.setPermissionCheckHandler(() => {
    permissions++
    return false
  })

  let last = performance.now()
  let mainThreadBlockedMs = 0
  setInterval(() => {
    const now = performance.now()
    mainThreadBlockedMs = Math.max(mainThreadBlockedMs, Math.round(now - last))
    last = now
  }, 10)
  let appPageAnswerMs = 0
  let probes = true
  const probe = (async () => {
    while (probes) {
      await pause(300)
      const began = performance.now()
      await appWindow.webContents.executeJavaScript('ultra.artifacts.list().then(() => 1)')
      appPageAnswerMs = Math.max(appPageAnswerMs, Math.round(performance.now() - began))
    }
  })()

  // A loop that threw names the error here. An endless one never settles.
  let threw
  webContents.executeJavaScript(START[FORM]).then((reason) => (threw = reason), () => undefined)
  await pause(5_000)
  window.destroy()
  const ended = performance.now()
  for (let quiet = 0; quiet < 10; ) {
    const began = performance.now()
    await pause(20)
    quiet = performance.now() - began < 60 ? quiet + 1 : 0
  }
  const appFreeAfterMs = Math.round(performance.now() - ended)
  probes = false
  await probe
  return { threw, mainThreadBlockedMs, appPageAnswerMs, appFreeAfterMs, requests, permissions, consoleMessages }
}

run()
  .then(
    (result) => console.log(`RESULT ${JSON.stringify(result)}`),
    (error) => console.log(`RESULT ${JSON.stringify({ error: error.message })}`)
  )
  .finally(() => app.exit())
