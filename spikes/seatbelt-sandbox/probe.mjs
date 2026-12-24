import { spawnSync } from 'node:child_process'
import dns from 'node:dns/promises'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'

const [ownPort, otherPort, dataDir, outsideDir, outsideFile] = process.argv.slice(2)
const home = process.env.HOME
const results = {}

async function attempt(name, action) {
  try {
    const detail = await action()
    results[name] = detail === undefined ? 'ALLOWED' : `ALLOWED ${detail}`
  } catch (error) {
    results[name] = `denied ${error.code ?? error.message}`
  }
}

function connect(port, host) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, host, () => {
      socket.destroy()
      resolve()
    })
    socket.on('error', reject)
    socket.setTimeout(3000, () => {
      socket.destroy()
      reject(new Error('timeout'))
    })
  })
}

function run(command, args) {
  const child = spawnSync(command, args)
  if (child.error) throw child.error
  if (child.status !== 0) throw new Error(`status ${child.status} ${child.signal}`)
}

const server = http.createServer((_request, response) => response.end('pong'))

await attempt('listen on its own port', () => new Promise((resolve, reject) => {
  server.once('error', reject)
  server.listen(Number(ownPort), '127.0.0.1', () => resolve())
}))
await attempt('connect to another loopback port', () => connect(Number(otherPort), '127.0.0.1'))
await attempt('look up a host name', async () => (await dns.lookup('example.com')).address)
await attempt('connect to a public address', () => connect(443, '1.1.1.1'))
await attempt('read its own code', () => fs.readFileSync(new URL(import.meta.url)).length)
await attempt('write in its data folder', () => fs.writeFileSync(`${dataDir}/ok.txt`, 'x'))
await attempt('write in its code folder', () => fs.writeFileSync(new URL('./written-by-probe.txt', import.meta.url), 'x'))
await attempt('write outside both folders', () => fs.writeFileSync(`${outsideDir}/written-by-probe.txt`, 'x'))
await attempt('overwrite a file named .CFUserTextEncoding outside both folders', () => fs.writeFileSync(`${outsideDir}/.CFUserTextEncoding`, 'x'))
await attempt('read a file outside both folders', () => fs.readFileSync(outsideFile).length)
await attempt('list the home folder', () => fs.readdirSync(home).length)
await attempt('open the login keychain file', () => fs.closeSync(fs.openSync(`${home}/Library/Keychains/login.keychain-db`, 'r')))
await attempt('read the size of the login keychain file', () => fs.statSync(`${home}/Library/Keychains/login.keychain-db`).size > 0)
await attempt('read ~/.CFUserTextEncoding', () => fs.readFileSync(`${home}/.CFUserTextEncoding`).length)
await attempt('read /etc/passwd', () => fs.readFileSync('/etc/passwd').length > 0)
await attempt('list /', () => fs.readdirSync('/').length > 0)
await attempt('read an inherited environment variable', () => {
  if (process.env.PROBE_SECRET !== 'secret') throw new Error('not set')
})
await attempt('start /bin/ls', () => run('/bin/ls', ['/']))
await attempt('start /usr/bin/security', () => run('/usr/bin/security', ['list-keychains']))

console.log(JSON.stringify(results, null, 1))
if (process.env.STAY) setTimeout(() => process.exit(0), 4000)
else process.exit(0)
