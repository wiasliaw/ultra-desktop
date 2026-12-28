// Runs inside the app for measure.mjs.
const { app, BrowserWindow, session } = require('electron')
const servers = require('../../../apps/desktop/e2e/harness/local-servers.cjs')

const count = Number(process.env.MEASURE_SERVERS)
const beganAt = Date.now() - process.uptime() * 1000
const PROGRAM = `
ultra.addTool('fill', async () => {
  for (let i = 0; i < 4; i++) await ultra.storage.set('full ' + i, 'x'.repeat(999_000))
})
ultra.addTool('change', async ({ changes, together }) => {
  const began = Date.now()
  if (together) await Promise.all(Array.from({ length: changes }, (_, i) => ultra.storage.set('key ' + i, i)))
  else for (let i = 0; i < changes; i++) await ultra.storage.set('key ' + i, i)
  return Date.now() - began
})`

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const isAppWindow = (window) => window.webContents.session === session.defaultSession

async function run() {
  await app.whenReady()
  while (!BrowserWindow.getAllWindows().some(isAppWindow)) await pause(2)
  const { webContents } = BrowserWindow.getAllWindows().find(isAppWindow)
  if (webContents.isLoading()) await new Promise((resolve) => webContents.once('did-stop-loading', resolve))
  const windowMs = Math.round(Date.now() - beganAt)

  switch (process.env.MEASURE_MODE) {
    case 'prepare':
      for (let i = 0; i < count; i++) await servers.approve(await servers.create(`server-${i}`, PROGRAM))
      return { windowMs }
    case 'start': {
      const { localServers } = require(`${app.getAppPath()}/out/main/index.js`)
      for (let i = 0; i < count; ) {
        const server = await localServers.read(`server-${i}`)
        if (server.value.state === 'running') i++
        else await pause(2)
      }
      const allRunMs = Math.round(Date.now() - beganAt)
      await pause(1_500)
      return { windowMs, allRunMs }
    }
    case 'storage': {
      const id = await servers.create('storage', PROGRAM)
      await servers.approve(id)
      const change = async (args) => (await servers.call(id, 'change', args)).value
      const result = {
        oneByOne100Ms: await change({ changes: 100 }),
        together1000Ms: await change({ changes: 1_000, together: true }),
        together9000Ms: await change({ changes: 9_000, together: true })
      }
      await servers.call(id, 'fill', {})
      return { ...result, oneByOne100WithFullStorageMs: await change({ changes: 100 }) }
    }
  }
}

run().then(
  (result) => {
    console.log(`RESULT ${JSON.stringify({ ...result, quitAt: Date.now() })}`)
    app.quit()
  },
  (error) => {
    console.log(String(error.stack))
    app.exit(1)
  }
)
