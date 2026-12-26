import { execFile } from 'node:child_process'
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
 * The parser runs in a process of its own, one at a time. Text of 1 MB can hold
 * V8 for more than a minute or take 1.8 GB, for example with many `\p{…}` in a
 * pattern. In the main process that stops the app, and the watchdog ends each
 * server.
 */
export async function codeProblem(code: string): Promise<string | undefined> {
  const verdict = await inTurn('parser', () => parse(code))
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
function parse(code: string): Promise<Verdict | undefined> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      ['-e', checkJs],
      { env: { ELECTRON_RUN_AS_NODE: '1' }, timeout: TIME_LIMIT_SECONDS * 1000, killSignal: 'SIGKILL' },
      (error, stdout) => {
        if (!error) resolve(Verdict.parse(JSON.parse(stdout)))
        // A string is the code of a system error: the process did not start.
        else if (typeof error.code === 'string') reject(error)
        else resolve(undefined)
      }
    )
    // The process can end before it read all of the code. The callback above reports that.
    child.stdin!.on('error', () => undefined)
    child.stdin!.end(code)
  })
}
