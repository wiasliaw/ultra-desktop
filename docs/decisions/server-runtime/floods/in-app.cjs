// Loaded with `electron -r` into the built app by run.mjs. Gives the loop to the server runtime of the app as
// the tool of a program, and then calls another tool. In the chosen form most loops throw at once, because the
// name does not exist. So the tool catches the error and goes on without an end.
const { app, BrowserWindow } = require('electron')
const { createRequire } = require('node:module')

const PROGRAM = `
ultra.addTool('loop', async () => { let i = 0; const big = 'x'.repeat(1e6); for (;;) { try { ${process.env.LOOP} } catch {} } })
ultra.addTool('ok', () => 'ok')`
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function run() {
  await app.whenReady()
  while (BrowserWindow.getAllWindows().length === 0) await pause(20)
  const [appWindow] = BrowserWindow.getAllWindows()
  await pause(1_500)
  const { servers } = createRequire(`${app.getAppPath()}/`)('./out/main/index.js')
  await servers.start('looper', PROGRAM)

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

  const timed = async (tool) => {
    const began = performance.now()
    const result = await servers.call('looper', tool, {})
    return [result.message ?? result.value, Math.round(performance.now() - began)]
  }
  const [call, callMs] = await timed('loop')
  const [nextCall, nextCallMs] = await timed('ok')
  probes = false
  await probe
  return { call, callMs, nextCall, nextCallMs, mainThreadBlockedMs, appPageAnswerMs }
}

run()
  .then(
    (result) => console.log(`RESULT ${JSON.stringify(result)}`),
    (error) => console.log(`RESULT ${JSON.stringify({ error: error.message })}`)
  )
  .finally(() => app.exit())
