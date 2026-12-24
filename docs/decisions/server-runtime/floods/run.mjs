// Runs hostile loops against the built app, one at a time, and prints one line of JSON for each.
//
//   node run.mjs page|frame|worker|app [name,name]
//
// page, frame and worker put the loop in a hidden window that this script opens: in the page itself, in a
// sandboxed child frame, or in a dedicated Worker that keeps its globals. app gives the loop to the server
// runtime of the app, as the tool of a program. APP_DIR is the folder of the app, after `pnpm build`.
//
// A loop can fill the memory of the machine. This script ends the app when its processes together hold more
// than 2 GB, and after 45 seconds.
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { page, worker } from './cases.mjs'

const [, , form, only] = process.argv
const appDir = process.env.APP_DIR ?? join(import.meta.dirname, '../../../../apps/desktop')
const electron = join(appDir, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
const cases = form === 'worker' ? worker : { ...worker, ...page }

const memoryOf = (pid) => {
  let main = 0
  let others = 0
  let sum = 0
  for (const line of execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8' }).trim().split('\n')) {
    const [own, parent, kb] = line.trim().split(/\s+/).map(Number)
    if (own === pid) main = kb / 1024
    if (parent === pid) others = Math.max(others, kb / 1024)
    if (own === pid || parent === pid) sum += kb / 1024
  }
  return { main, others, sum }
}

async function run(name, loop) {
  const dirs = [mkdtempSync(join(tmpdir(), 'flood-data-')), mkdtempSync(join(tmpdir(), 'flood-home-'))]
  const began = Date.now()
  const app = spawn(electron, ['-r', join(import.meta.dirname, form === 'app' ? 'in-app.cjs' : 'in-window.cjs'), '.', '-ApplePersistenceIgnoreState', 'YES'], {
    cwd: appDir,
    env: { ...process.env, HOME: dirs[1], ULTRA_USER_DATA_DIR: dirs[0], FORM: form, LOOP: loop },
    stdio: ['ignore', 'pipe', 'ignore']
  })
  let output = ''
  app.stdout.on('data', (chunk) => (output += chunk))
  const most = { main: 0, others: 0 }
  let endedByScript
  const watch = setInterval(() => {
    const now = memoryOf(app.pid)
    most.main = Math.max(most.main, Math.round(now.main))
    most.others = Math.max(most.others, Math.round(now.others))
    if (now.sum > 2048) endedByScript ??= 'the app held more than 2 GB'
    if (Date.now() - began > 45_000) endedByScript ??= 'no result after 45 seconds'
    if (endedByScript) app.kill('SIGKILL')
  }, 150)
  await new Promise((resolve) => app.once('exit', resolve))
  clearInterval(watch)
  const line = output.split('\n').find((candidate) => candidate.startsWith('RESULT '))
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  return { form, name, ...(line && JSON.parse(line.slice(7))), appRanMs: Date.now() - began, mostMbMainProcess: most.main, mostMbOtherProcess: most.others, endedByScript }
}

for (const name of only ? only.split(',') : Object.keys(cases)) console.log(JSON.stringify(await run(name, cases[name])))
