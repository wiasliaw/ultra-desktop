import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const OUTPUT = new URL('../fixtures/claude-code-samples.json', import.meta.url)

const SAFE_KEYS = new Set([
  'loggedIn',
  'authMethod',
  'apiProvider',
  'analyticsDisabled',
  'projectsDirectory',
  'configDirectory',
  'loginExpiresAt',
  'consoleProfileSignInOffered',
  'subscriptionType',
  'storedClaudeAiLogin',
  'planTier'
])

function run(args, env) {
  return new Promise((resolve, reject) => {
    execFile('claude', args, { env }, (error, stdout) => {
      if (error && typeof error.code !== 'number') reject(error)
      else resolve({ args, exitCode: error ? error.code : 0, stdout })
    })
  })
}

function redact(sample, home) {
  const fields = JSON.parse(sample.stdout)
  const hidden = Object.entries(fields).filter(([key]) => !SAFE_KEYS.has(key))
  const redacted = { ...fields, ...Object.fromEntries(hidden.map(([key]) => [key, '<redacted>'])) }
  const stdout = `${JSON.stringify(redacted, null, 2)}\n`.replaceAll(home, '~')
  for (const [key, value] of hidden) {
    if (typeof value === 'string' && stdout.includes(value)) throw new Error(`redaction left the value of ${key}`)
  }
  return { ...sample, stdout }
}

const realHome = homedir()
const realEnv = { HOME: realHome, USER: process.env.USER, PATH: process.env.PATH }
const emptyHome = await mkdtemp(join(tmpdir(), 'claude-empty-home-'))
const emptyEnv = { ...realEnv, HOME: emptyHome, CLAUDE_CONFIG_DIR: join(emptyHome, '.claude') }

try {
  const version = await run(['--version'], realEnv)
  const loggedIn = await run(['auth', 'status', '--json'], realEnv)
  const loggedOut = await run(['auth', 'status', '--json'], emptyEnv)
  if (JSON.parse(loggedIn.stdout).loggedIn !== true) throw new Error('sign in to Claude Code before recording')
  if (JSON.parse(loggedOut.stdout).loggedIn !== false) throw new Error('the empty config dir is not logged out')
  const samples = {
    version,
    authStatusLoggedIn: redact(loggedIn, realHome),
    authStatusLoggedOut: redact(loggedOut, emptyHome)
  }
  await writeFile(OUTPUT, `${JSON.stringify(samples, null, 2)}\n`)
} finally {
  await rm(emptyHome, { recursive: true, force: true })
}
