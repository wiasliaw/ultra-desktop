import { execFile } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { codeProblem, MAX_CODE_BYTES } from './server-code'

const fill = (text: string) => text.repeat(Math.floor(MAX_CODE_BYTES / text.length))

/** One function with so many parameters that V8 needs a long time for them, but little memory: 23 s and 260 MB for 1 MB in Node.js 24. */
const slowCode = (bytes: number) => `(${'{a}={},'.repeat(bytes / 7 - 2)}...b)=>0`

const countChildProcesses = () =>
  new Promise<number>((resolve) => execFile('pgrep', ['-P', String(process.pid)], (_, stdout) => resolve(stdout.split('\n').filter(Boolean).length)))

describe('codeProblem', () => {
  it.each([
    ['a tool', `ultra.addTool('add', async ({ a, b }) => a + b)`],
    ['sloppy mode, as in the runtime', 'with (Math) { PI }'],
    ['a value of 1 MB', `const text = "${fill('a').slice(0, -20)}"`],
    ['the word import in text', `// import x from 'y'\nconst a = "import('x')", b = /import(x)/, c = \`import \${a}\``],
    ['the word import as a name of a property', `const store = { import(x) { return x }, importAll: 1 }\nstore.import('x')`]
  ])('accepts %s', async (_, code) => {
    expect(await codeProblem(code)).toBeUndefined()
  })

  it.each([
    ['a missing value', 'const a = 1\nconst b = ;', 'code, line 2: Unexpected token'],
    ['a second declaration of a name', 'let a\nlet a', 'code, line 2: '],
    ['an await that only a module has', '\n\nawait 1', 'code, line 3: '],
    ['an export', 'export const a = 1', 'code, line 1: '],
    ['brackets that are too deep for the parser', fill('('), 'code']
  ])('refuses %s and names the line', async (_, code, problem) => {
    expect(await codeProblem(code)).toContain(problem)
  })

  it.each([
    ['a static import', `const a = 1\nimport b from 'b'`, 2],
    ['a static import without a name', `import 'b'`, 1],
    ['an import() in a tool', `ultra.addTool('a',\n  () => import('b'))`, 2],
    ['an import() with a comment inside', `import/**/(\n'b')`, 1],
    ['an import() in a template', '`\n${import("b")}`', 2],
    ['an import.meta', 'const url = import.meta.url', 1]
  ])('refuses %s and says what to do', async (_, code, line) => {
    expect(await codeProblem(code)).toMatch(new RegExp(`^code, line ${line}: the runtime has no import.*Put all the code into this one file`))
  })

  it('does not run the code', async () => {
    expect(await codeProblem(`process.stdout.write('ran'); process.exit(1); throw new Error('ran')`)).toBeUndefined()
  })

  it('runs one parser at a time, also when several checks arrive at once', async () => {
    let done = false
    const checks = Promise.all([1, 2, 3].map(() => codeProblem(slowCode(MAX_CODE_BYTES / 8)))).finally(() => (done = true))
    const counts: number[] = []
    while (!done) counts.push(await countChildProcesses())

    expect(await checks).toEqual(Array(3).fill(expect.stringContaining('Duplicate parameter name')))
    expect(Math.max(...counts)).toBe(1)
  })

  it('gives up after 5 seconds on code that holds the parser, and the app stays responsive', { timeout: 20_000 }, async () => {
    let longestPause = 0
    const started = performance.now()
    let last = started
    const beat = setInterval(() => {
      longestPause = Math.max(longestPause, performance.now() - last)
      last = performance.now()
    }, 10)

    const problem = await codeProblem(slowCode(MAX_CODE_BYTES))

    clearInterval(beat)
    expect(problem).toContain('does not parse within 5 seconds')
    // A parser that crashes gives the same answer, but earlier.
    expect(performance.now() - started).toBeGreaterThan(4_900)
    expect(longestPause).toBeLessThan(1_000)
  })
})
