// Runs in a process of its own (see server-code.ts). Compiles the code from
// stdin and never runs it.
const { Script } = require('node:vm')
const { Worker } = require('node:worker_threads')

// The app holds the other end of pipe 3 and never writes to it. The pipe closes
// when the app is gone, also after a crash. The compiler blocks this thread, so
// a second one waits for that and ends the process.
const endWithTheApp = `
  const { Socket } = require('node:net')
  new Socket({ fd: 3, readable: true }).on('close', () => process.kill(process.pid, 'SIGKILL')).resume()
`
new Worker(endWithTheApp, { eval: true }).unref()

function errorOf(code) {
  try {
    new Script(code, { filename: 'code' })
    return undefined
  } catch (error) {
    return { message: error.message.slice(0, 300), line: Number(/^code:(\d+)/.exec(error.stack)?.[1]) || undefined }
  }
}

function check(code) {
  const syntax = errorOf(code)
  // \u0069 is the letter i. JavaScript allows this escape in a name, a string,
  // a comment and a pattern, but not in a keyword. So the changed code has a
  // new error exactly where it uses the keyword `import`.
  const escaped = errorOf(code.replace(/\bimport\b/g, '\\u0069mport'))
  if (escaped && escaped.message !== syntax?.message) return { kind: 'import', line: escaped.line }
  return syntax ? { kind: 'syntax', ...syntax } : { kind: 'ok' }
}

let code = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => (code += chunk))
process.stdin.on('end', () => process.stdout.write(JSON.stringify(check(code))))
