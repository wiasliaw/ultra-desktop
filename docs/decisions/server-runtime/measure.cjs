// Measures the start time and the memory of a local server in the real app.
// docs/decisions/server-runtime.md says how to run it. Prints one line of JSON.
const { app, BrowserWindow, session } = require('electron')
const { spawnSync } = require('node:child_process')
const { createRequire } = require('node:module')

const SERVERS = 10
const PROGRAM = `ultra.addTool('echo', (args) => args)`

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const timed = async (work) => {
  const began = performance.now()
  const result = await work()
  return { ms: Math.round((performance.now() - began) * 10) / 10, result }
}

/** The number that Activity Monitor shows under Memory, in MB. */
function footprint(pids) {
  const report = String(spawnSync('/usr/bin/footprint', ['-f', 'bytes', ...pids.flatMap((pid) => ['-p', String(pid)])]).stdout)
  const sizes = [...report.matchAll(/^.*\[(\d+)\].*Footprint: (\d+) B/gm)].map(([, pid, bytes]) => [Number(pid), Number(bytes) / 1024 / 1024])
  if (sizes.length !== pids.length) throw new Error(`footprint reported ${sizes.length} of ${pids.length} processes:\n${report}`)
  return Object.fromEntries(sizes)
}
const appFootprint = () => {
  const metrics = app.getAppMetrics()
  const sizes = footprint(metrics.map(({ pid }) => pid))
  const byType = {}
  for (const { pid, type } of metrics) byType[type] = (byType[type] ?? 0) + sizes[pid]
  return byType
}

/** A hidden window with an empty page: the part of the cost that no design of this form can avoid. */
async function measureEmptyWindow(index) {
  let window
  const { ms } = await timed(async () => {
    window = new BrowserWindow({ show: false, webPreferences: { session: session.fromPartition(`empty-${index}`) } })
    await window.loadURL('about:blank')
  })
  await pause(1_000)
  const [mb] = Object.values(footprint([window.webContents.getOSProcessId()]))
  window.destroy()
  return { ms, mb }
}

async function run() {
  await app.whenReady()
  while (BrowserWindow.getAllWindows().length === 0) await pause(20)
  const [window] = BrowserWindow.getAllWindows()
  if (window.webContents.isLoading()) await new Promise((resolve) => window.webContents.once('did-stop-loading', resolve))
  await pause(3_000)
  const { servers } = createRequire(`${app.getAppPath()}/`)('./out/main/index.js')

  // The first server also starts the thread of the watchdog, once for the app.
  const memoryWithoutServer = appFootprint()
  const first = await servers.start('first', PROGRAM)
  if (!first.ok) throw new Error(first.message)
  await pause(3_000)
  const memoryBefore = appFootprint()
  const startMs = []
  const echoMs = []
  const serverPids = []
  const empty = []
  for (let index = 0; index < SERVERS; index++) {
    const known = new Set(BrowserWindow.getAllWindows())
    const start = await timed(() => servers.start(`measured-${index}`, PROGRAM))
    if (!start.result.ok) throw new Error(start.result.message)
    startMs.push(start.ms)
    serverPids.push(BrowserWindow.getAllWindows().find((candidate) => !known.has(candidate)).webContents.getOSProcessId())
    const echo = await timed(() => servers.call(`measured-${index}`, 'echo', { index }))
    if (echo.result.value.index !== index) throw new Error('wrong answer')
    echoMs.push(echo.ms)
    await pause(500)
    empty.push(await measureEmptyWindow(index))
    await pause(500)
  }
  await pause(3_000)
  const memoryAfter = appFootprint()
  const serverMb = Object.values(footprint(serverPids))
  return { startMs, echoMs, serverMb, emptyMs: empty.map(({ ms }) => ms), emptyMb: empty.map(({ mb }) => mb), memoryWithoutServer, memoryBefore, memoryAfter }
}

run()
  .then(
    (result) => console.log(`RESULT ${JSON.stringify(result)}`),
    (error) => console.log(`RESULT ${JSON.stringify({ error: String(error.stack) })}`)
  )
  .finally(() => app.exit())
