import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { text } from 'node:stream/consumers'
import { z } from 'zod'
import checkJs from './server-code-check.js?raw'
import { createTurns } from './turns'

export const MAX_CODE_BYTES = 1024 * 1024
const TIME_LIMIT_SECONDS = 5

const Verdict = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ok') }),
  z.object({ kind: z.literal('import'), line: z.number().optional() }),
  z.object({ kind: z.literal('syntax'), message: z.string(), line: z.number().optional() })
])
type Verdict = z.infer<typeof Verdict>

const inTurn = createTurns()

/**
 * What the agent must correct in the code of a server, or undefined. Parses the
 * code with V8, as a classic script, because the runtime evaluates it with the
 * same engine and in the same way. Does not run it.
 *
 * The parser runs in a process of its own, one at a time. In the V8 of the app
 * (Electron 45.6.0), one text of 1 MB takes 11 s and another one takes 320 MB.
 * In the main process that stops the app, and the watchdog ends each server.
 * The comments of pull request 23 have the texts and the commands.
 */
export async function codeProblem(code: string): Promise<string | undefined> {
  const verdict = await inTurn('parser', () => parse(code)).catch(() => 'no-parser' as const)
  if (verdict === 'no-parser') return 'code: the app could not start the check of the code. Call the tool again.'
  if (verdict === undefined) return `code: it does not parse within ${TIME_LIMIT_SECONDS} seconds. Make it shorter or simpler.`
  const place = 'line' in verdict && verdict.line !== undefined ? `code, line ${verdict.line}` : 'code'
  switch (verdict.kind) {
    case 'ok':
      return undefined
    case 'import':
      return `${place}: the runtime has no import, no import() and no import.meta. Put all the code into this one file and remove the import.`
    case 'syntax':
      return `${place}: ${verdict.message}. The app evaluates the code as one classic script, not as a module: no export, and no await or return outside a function.`
  }
}

/** Undefined when the parser gave no answer: the app ended it at the time limit, or the code made it crash. */
async function parse(code: string): Promise<Verdict | undefined> {
  const child = spawn(process.execPath, ['-e', checkJs], {
    env: { ELECTRON_RUN_AS_NODE: '1' },
    // The last pipe tells the parser that the app is gone.
    stdio: ['pipe', 'pipe', 'ignore', 'pipe'],
    timeout: TIME_LIMIT_SECONDS * 1000,
    killSignal: 'SIGKILL'
  })
  // A process that cannot start has no pipes. It reports the error here.
  await once(child, 'spawn')
  // The process can end before it read all of the code. Its exit code reports that.
  child.stdin!.on('error', () => undefined)
  child.stdin!.end(code)
  const [[exitCode], answer] = await Promise.all([once(child, 'close'), text(child.stdout!)])
  return exitCode === 0 ? Verdict.parse(JSON.parse(answer)) : undefined
}
