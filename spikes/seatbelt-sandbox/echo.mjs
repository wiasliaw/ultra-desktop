import net from 'node:net'

process.stdin.once('data', (input) => {
  const server = net.createServer()
  const report = (listen) => {
    process.stdout.write(`received:${input.toString().trim()} listen:${listen}\n`)
    process.exit(0)
  }
  server.once('error', (error) => report(error.code))
  server.listen(47911, '127.0.0.1', () => report('ALLOWED'))
})
