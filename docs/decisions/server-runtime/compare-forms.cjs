// Throwaway comparison of the forms of a hidden sandboxed frame, inside the
// real app. No part of the app uses this file. docs/decisions/server-runtime.md
// says how to run it and what it found. Prints one line of JSON.
//
// FORM     iframe | iframe-1px | shared-window | view | window
// THROTTLE on | off (the backgroundThrottling setting of Electron)
// WAIT_MS  how long the app stays minimized before the second measurement
const { app, BrowserWindow, WebContentsView, session } = require('electron')
const { execFileSync } = require('node:child_process')
const { mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const { FORM, THROTTLE } = process.env
const WAIT_MS = Number(process.env.WAIT_MS)
const backgroundThrottling = THROTTLE === 'on'
const IDS = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']
const POLICY = "default-src 'none'; script-src 'unsafe-inline'; sandbox allow-scripts"

const PROGRAM = `<!doctype html><script>
let count = 0
const heard = []
addEventListener('message', (event) => heard.push(event.data))
const tools = {
  echo: () => 'echo',
  count: () => ++count,
  heard: () => heard,
  loop: () => { for (;;); },
  ten_timers: async () => {
    const began = performance.now()
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 10))
    return Math.round(performance.now() - began)
  },
  cpu: () => {
    const began = performance.now()
    let sum = 0
    for (let i = 0; i < 5e7; i++) sum = (sum + i * 31) % 1000003
    return Math.round(performance.now() - began)
  },
  // Any frame can reach the other frames of its window by index.
  tell_siblings: () => {
    let told = 0
    for (let i = 0; i < parent.frames.length; i++) {
      if (parent.frames[i] === window) continue
      parent.frames[i].postMessage('data of ' + location.host, '*')
      told++
    }
    return told
  }
}
</script>`

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const within = (ms, work) => Promise.race([work.catch((error) => `failed: ${error.message}`), pause(ms).then(() => 'no answer')])
const processRuns = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// The iframe forms load from the artifact store of the app, in its window.
for (const id of IDS) {
  const dir = join(process.env.ULTRA_USER_DATA_DIR, 'artifacts', id)
  mkdirSync(dir, { recursive: true })
  const now = new Date().toISOString()
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id, title: id, createdAt: now, updatedAt: now, tools: [] }))
  writeFileSync(join(dir, 'index.html'), PROGRAM)
}

/** The other forms load the same program in a session of their own. */
function ownSession(name) {
  const own = session.fromPartition(name)
  if (own.protocol.isProtocolHandled('artifact')) return own
  own.protocol.handle('artifact', (request) => {
    const isHost = new URL(request.url).hostname === 'host'
    const frames = IDS.map((id) => `<iframe sandbox="allow-scripts" src="artifact://${id}/"></iframe>`).join('')
    return new Response(isHost ? `<!doctype html>${frames}` : PROGRAM, {
      headers: { 'content-type': 'text/html', 'content-security-policy': isHost ? "default-src 'none'; frame-src artifact:" : POLICY }
    })
  })
  return own
}

async function frameOf(contents, id) {
  for (;;) {
    const frame = contents.mainFrame.framesInSubtree.find((candidate) => candidate.url.startsWith(`artifact://${id}`))
    if (frame && (await within(200, frame.executeJavaScript('typeof tools'))) === 'object') return frame
    await pause(5)
  }
}

const views = []
let sharedWindow
async function open(id, appWindow) {
  if (FORM === 'iframe' || FORM === 'iframe-1px') {
    const contents = appWindow.webContents
    contents.setBackgroundThrottling(backgroundThrottling)
    const style = FORM === 'iframe' ? 'display:none' : 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none'
    await contents.executeJavaScript(`{
      const frame = Object.assign(document.createElement('iframe'), { id: 'server-${id}', src: 'artifact://${id}/' })
      frame.sandbox = 'allow-scripts'
      frame.style.cssText = '${style}'
      document.documentElement.append(frame)
    } 0`)
    const frame = await frameOf(contents, id)
    return { frame, pid: frame.osProcessId, end: () => contents.executeJavaScript(`document.getElementById('server-${id}').remove()`) }
  }
  if (FORM === 'shared-window') {
    if (!sharedWindow) {
      sharedWindow = new BrowserWindow({ show: false, webPreferences: { session: ownSession('shared'), backgroundThrottling } })
      await sharedWindow.loadURL('artifact://host/')
    }
    const frame = await frameOf(sharedWindow.webContents, id)
    return { frame, pid: frame.osProcessId, end: () => process.kill(frame.osProcessId, 'SIGKILL') }
  }
  const webPreferences = { session: ownSession(id), backgroundThrottling }
  const holder = FORM === 'window' ? new BrowserWindow({ show: false, webPreferences }) : new WebContentsView({ webPreferences })
  views.push(holder)
  const { webContents } = holder
  await webContents.loadURL(`artifact://${id}/`)
  return {
    frame: webContents.mainFrame,
    pid: webContents.getOSProcessId(),
    end: () => {
      webContents.forcefullyCrashRenderer()
      webContents.close()
    }
  }
}

const call = (server, tool) => server.frame.executeJavaScript(`tools.${tool}()`)
async function measure(server) {
  const began = performance.now()
  await call(server, 'echo')
  const echoMs = Math.round((performance.now() - began) * 10) / 10
  return {
    echoMs,
    tenTimersMs: await call(server, 'ten_timers'),
    cpuMs: await call(server, 'cpu'),
    count: await call(server, 'count'),
    // macOS runs a process at background priority below 5.
    priority: Number(execFileSync('ps', ['-o', 'pri=', '-p', String(server.pid)]))
  }
}

async function run() {
  await app.whenReady()
  while (BrowserWindow.getAllWindows().length === 0) await pause(20)
  const [appWindow] = BrowserWindow.getAllWindows()
  await pause(2_000)
  const state = () => ({ minimized: appWindow.isMinimized(), focused: appWindow.isFocused() })

  const first = await open(IDS[0], appWindow)
  const second = await open(IDS[1], appWindow)
  const before = await measure(first)
  const siblingsTold = await call(first, 'tell_siblings')
  await pause(200)
  const siblingHeard = await call(second, 'heard')

  appWindow.minimize()
  await pause(1_500)
  execFileSync('open', ['-a', 'Finder'])
  await pause(1_000)
  const atStart = state()
  await pause(WAIT_MS)
  const after = await measure(first)
  const window = { atStart, atEnd: state() }
  appWindow.restore()
  await pause(500)

  const looping = call(first, 'loop').catch(() => undefined)
  await pause(500)
  const loop = { otherServer: await within(3_000, call(second, 'echo')), appPage: await within(3_000, appWindow.webContents.executeJavaScript('"answers"')) }
  const endBegan = performance.now()
  await first.end()
  while (processRuns(first.pid) && performance.now() - endBegan < 20_000) await pause(20)
  loop.processRanAfterEndMs = Math.round(performance.now() - endBegan)
  void looping

  const countBeforeReload = await call(second, 'count')
  appWindow.webContents.reload()
  await pause(1_500)
  const reload = { countBeforeReload, countAfterReload: await within(3_000, call(second, 'count')) }

  // Without the line in the app that quits with its window, does the form keep the app open?
  appWindow.removeAllListeners('closed')
  let appQuits = false
  app.on('window-all-closed', () => (appQuits = true))
  appWindow.close()
  await pause(2_000)
  return { form: FORM, throttle: THROTTLE, waitMs: WAIT_MS, window, before, after, siblingsTold, siblingHeard, loop, reload, appQuits }
}

run()
  .then(
    (result) => console.log(`RESULT ${JSON.stringify(result)}`),
    (error) => console.log(`RESULT ${JSON.stringify({ form: FORM, error: String(error.stack) })}`)
  )
  .finally(() => app.exit())
