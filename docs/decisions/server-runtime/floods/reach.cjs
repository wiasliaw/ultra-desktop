// Loaded with `electron -r` into the built app. A program collects each function that it can reach from its
// globals, and calls each one with several kinds of `this` and of arguments. The main process counts the
// console messages and the requests of the server, and its own memory. The last call is a control: one import()
// must count as one message. Prints one line of JSON.
const { app, BrowserWindow } = require('electron')
const { createRequire } = require('node:module')

const PROGRAM = `
const { apply, construct, ownKeys, getOwnPropertyDescriptor } = Reflect
const { getPrototypeOf } = Object
const seen = new Set()
const queue = []
const add = (value) => {
  if (((typeof value === 'object' && value !== null) || typeof value === 'function') && !seen.has(value)) { seen.add(value); queue.push(value) }
}
add(globalThis)
for (const value of [(function* () {})(), (async function* () {})(), Promise.resolve(), [][Symbol.iterator](), new Map().entries(), new Set().values(), 'a'.matchAll(/a/g), new URL('a:b'), new URL('a:b?c').searchParams.entries(), new TextEncoder(), new TextDecoder(), new Intl.Segmenter().segment('a'), new Intl.Segmenter().segment('a')[Symbol.iterator](), new WeakRef({}), (function () { return arguments })()]) add(value)
try { structuredClone(() => {}) } catch (error) { add(error) }
while (queue.length) {
  const value = queue.pop()
  add(getPrototypeOf(value))
  for (const key of ownKeys(value)) {
    const property = getOwnPropertyDescriptor(value, key)
    if (property) { add(property.value); add(property.get); add(property.set) }
  }
}
const functions = [...seen].filter((value) => typeof value === 'function')
const selves = () => [undefined, {}, [3, 1, 2], 'text', 5, new Map([[1, 2]]), new Set([1]), new Date(0), /x/g, Promise.resolve(1), new URL('https://x.invalid/a?b=c'), new URLSearchParams('a=b'), new TextDecoder(), new TextEncoder(), new Uint8Array(8), new ArrayBuffer(8), new Error('e'), () => 1, new Intl.DateTimeFormat(), new Intl.NumberFormat()]
const argumentLists = () => [[], [1], ['https://x.invalid/'], [{}], [() => 1], ['x', {}], [[1, 2], 1], [new Uint8Array(8)], [Symbol.iterator], ['a', 'b', 'c']]
let calls = 0
ultra.addTool('count', () => functions.length)
ultra.addTool('call', ({ index }) => {
  for (const list of argumentLists()) {
    for (const self of selves()) { calls++; try { apply(functions[index], self, list) } catch {} }
    calls++
    try { construct(functions[index], list) } catch {}
  }
  return calls
})
ultra.addTool('control', () => import('https://x.invalid/control').catch(() => 'blocked'))`
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function run() {
  await app.whenReady()
  while (BrowserWindow.getAllWindows().length === 0) await pause(20)
  const [appWindow] = BrowserWindow.getAllWindows()
  await pause(1_500)
  const { servers } = createRequire(`${app.getAppPath()}/`)('./out/main/index.js')
  const started = await servers.start('reach', PROGRAM)
  if (!started.ok) throw new Error(started.message)
  const { webContents } = BrowserWindow.getAllWindows().find((window) => window !== appWindow)
  let consoleMessages = 0
  let requests = 0
  webContents.on('console-message', () => consoleMessages++)
  webContents.session.webRequest.onBeforeRequest((_details, respond) => {
    requests++
    respond({ cancel: true })
  })

  const { value: functions } = await servers.call('reach', 'count', {})
  const before = process.memoryUsage.rss()
  let calls = 0
  const failed = []
  for (let index = 0; index < functions; index++) {
    const result = await servers.call('reach', 'call', { index })
    if (result.ok) calls = result.value
    else failed.push([index, result.message])
  }
  const mainProcessGrewMb = Math.round((process.memoryUsage.rss() - before) / 1024 / 1024)
  const counted = { consoleMessages, requests }
  await servers.call('reach', 'control', {})
  await pause(200)
  return { functions, calls, failed, ...counted, mainProcessGrewMb, consoleMessagesAfterControl: consoleMessages }
}

run()
  .then(
    (result) => console.log(`RESULT ${JSON.stringify(result)}`),
    (error) => console.log(`RESULT ${JSON.stringify({ error: error.message })}`)
  )
  .finally(() => app.exit())
