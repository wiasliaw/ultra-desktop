// Measures how 10 local servers change the start and the quit of the app, and
// how long a change of the storage takes. devdoc/decisions/server-service.md says
// how to run it. Each start of the app gets its own temporary home and data.
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const RUNS = 10
const SERVERS = 10
const appDir = resolve(import.meta.dirname, '../../../apps/desktop')
const electron = createRequire(join(appDir, 'package.json'))('electron')
const root = await mkdtemp(join(tmpdir(), 'ultra-desktop-measure-'))

async function runApp(folder, mode, servers) {
  const home = join(root, folder, 'home')
  const userData = join(root, folder, 'data')
  await mkdir(home, { recursive: true })
  await mkdir(userData, { recursive: true })
  const app = spawn(electron, ['-r', join(import.meta.dirname, 'measure-in-app.cjs'), '.', '-ApplePersistenceIgnoreState', 'YES'], {
    cwd: appDir,
    env: { ...process.env, HOME: home, ULTRA_USER_DATA_DIR: userData, MEASURE_MODE: mode, MEASURE_SERVERS: String(servers) },
    stdio: ['ignore', 'pipe', 'ignore']
  })
  let output = ''
  app.stdout.on('data', (chunk) => (output += chunk))
  const code = await new Promise((done) => app.once('exit', done))
  const ended = Date.now()
  const line = output.split('\n').find((candidate) => candidate.startsWith('RESULT '))
  if (!line || code !== 0) throw new Error(`exit code ${code}: ${output}`)
  const { quitAt, ...result } = JSON.parse(line.slice('RESULT '.length))
  return { ...result, quitMs: ended - quitAt }
}

try {
  console.log(JSON.stringify({ mode: 'storage', ...(await runApp('storage', 'storage', 0)) }))
  await runApp('with', 'prepare', SERVERS)
  await runApp('without', 'prepare', 0)
  for (let run = 0; run < RUNS; run++) {
    for (const [folder, servers] of [['without', 0], ['with', SERVERS]]) console.log(JSON.stringify({ mode: 'start', servers, ...(await runApp(folder, 'start', servers)) }))
  }
} finally {
  await rm(root, { recursive: true, force: true })
}
