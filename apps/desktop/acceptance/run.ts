/**
 * Acceptance run with the real Claude Code, the real model and real MCP
 * servers. It drives the built app, stops for every decision that belongs to
 * a person, and saves a screenshot of each step.
 *
 *   pnpm acceptance [first-mcp-url] [second-mcp-url]
 */
import { _electron as electron } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { acceptanceLaunch } from './env.ts'
import { printSummary, runAcceptance } from './flow.ts'

const DEFAULT_SERVERS = ['https://mcp.linear.app/mcp', 'https://mcp.deepwiki.com/mcp'] as const

const [first = DEFAULT_SERVERS[0], second = DEFAULT_SERVERS[1]] = process.argv.slice(2)
const appDir = resolve(import.meta.dirname, '..')
const runDir = join(appDir, 'acceptance-results', new Date().toISOString().replace(/[:.]/g, '-'))
const userDataDir = join(runDir, 'user-data')
await mkdir(userDataDir, { recursive: true })

const terminal = createInterface({ input: process.stdin, output: process.stdout })
const say = (line: string) => console.log(line)

say('Ultra Desktop acceptance run')
say(`  first server:  ${first}`)
say(`  second server: ${second}`)
say(`  results:       ${runDir}`)
say('This run uses your Claude Code login and sends prompts to the real model.')
say('It asks before every write. The app data of this run stays in the results folder.')
say('Tokens are stored with the keychain of macOS. When macOS asks for access to the keychain, choose Allow.')

const results = await runAcceptance({
  launch: () => electron.launch(acceptanceLaunch(appDir, userDataDir, process.env)),
  keychain: 'system',
  serverUrls: [first, second],
  confirm: async (question) => /^y(es)?$/i.test((await terminal.question(`\n${question} [y/N] `)).trim()),
  handOver: async (instruction) => {
    await terminal.question(`\n${instruction}\nPress Enter when it is done. `)
  },
  say,
  outDir: join(runDir, 'screenshots'),
  writeValue: `Ultra Desktop acceptance ${new Date().toISOString().slice(0, 16).replace('T', ' ')} (safe to delete)`,
  authorizeTimeoutMs: 5 * 60_000,
  agentTimeoutMs: 5 * 60_000
})
terminal.close()
process.exitCode = printSummary(results, say) ? 0 : 1
