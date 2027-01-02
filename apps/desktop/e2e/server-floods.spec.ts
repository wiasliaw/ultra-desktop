import type { ElectronApplication } from '@playwright/test'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, readyClaude, test } from './fixtures'
import { agentTool, approve, COUNTER_SERVER, createServer, eventsIn, inServerPage, inService, limitAppMemory, processRuns, serversOf, serverWindows, storeCode, toolsIn } from './server-helpers'

// A program that sends messages to the main process in a loop fills the queue
// there faster than the main process works through it. The time limit of a call
// is then late, and the app window stops. devdoc/decisions/server-runtime.md has
// the loops that did this and the memory that each one took.
test.use({ claude: readyClaude })

// Eleven servers that do nothing hold about 1.6 GB together.
const MANY_SERVERS = '@many-servers'
test.beforeEach(({ electronApp }, { tags }) => limitAppMemory(electronApp, tags.includes(MANY_SERVERS) ? 3072 : 2048))

const mainProcessMb = (app: ElectronApplication) => app.evaluate(() => process.memoryUsage.rss() / 1024 / 1024)
/** Since the start of the app. The system counts it, so no short peak is missing. */
const highestMainProcessMb = (app: ElectronApplication) => app.evaluate(() => process.resourceUsage().maxRSS / 1024)

test.afterEach(async ({ electronApp }, { title }) => {
  const mb = await highestMainProcessMb(electronApp).catch(() => 'the app ended')
  console.log(JSON.stringify({ test: title, highestMainProcessMb: typeof mb === 'number' ? Math.round(mb) : mb }))
})

// Each one grew the main process or stopped the app window when a program could do it. `i` counts the turns.
const FLOODS = {
  'the console': `console.log('line ' + i)`,
  'uncaught errors': `for (let k = 0; k < 1000; k++) setTimeout(() => { throw new Error('timer ' + i + k) })
    try { for (let k = 0; k < 1000; k++) reportError(new Error('reported ' + i + k)) } catch {}
    await new Promise((resolve) => setTimeout(resolve))`,
  rejections: `for (let k = 0; k < 1000; k++) Promise.reject(new Error('rejection ' + i + k))
    await new Promise((resolve) => setTimeout(resolve))`,
  blobs: `new Blob([String(i)])`,
  'blob addresses': `URL.createObjectURL(new Blob(['x']))`,
  'broadcast channels': `new BroadcastChannel('flood ' + i).postMessage('x')`,
  'nested workers': `new Worker(URL.createObjectURL(new Blob([''])))`,
  'permission queries': `navigator.permissions.query({ name: 'notifications' }).catch(() => {})`,
  'media queries': `navigator.mediaCapabilities.decodingInfo({ type: 'file', video: { contentType: 'video/mp4; codecs=avc1.42E01E', width: 100, height: 100, bitrate: 1000, framerate: 30 } }).catch(() => {})`,
  'video decoders': `new VideoDecoder({ output() {}, error() {} }).configure({ codec: 'avc1.42E01E' })`,
  'the title': `document.title = 'title ' + i`,
  'the text of a title element': `globalThis.text ??= document.head.appendChild(document.createElement('title')).appendChild(new Text(''))
    text.data = 'title ' + i`,
  'window moves': `window.moveTo(i % 500, 0)`,
  'window sizes': `window.resizeTo(300 + (i % 500), 300)`,
  popups: `window.open('about:blank')`,
  reloads: `location.reload()`,
  'form submits': `globalThis.form ??= document.documentElement.appendChild(Object.assign(document.createElement('form'), { action: 'https://x.invalid/' }))
    form.submit()`,
  'links to a new window': `Object.assign(document.createElement('a'), { href: 'https://x.invalid/', target: '_blank' }).click()`,
  'child frames': `document.documentElement.append(document.createElement('iframe'))`,
  dialogs: `confirm('x')`,
  'print requests': `print()`,
  'name lookups': `document.head.append(Object.assign(document.createElement('link'), { rel: 'dns-prefetch', href: 'https://x' + i + '.invalid/' }))`,
  vibration: `navigator.vibrate(1)`,
  'full screen requests': `document.documentElement.requestFullscreen().catch(() => {})`,
  'pointer lock requests': `document.documentElement.requestPointerLock()?.catch(() => {})`,
  'camera requests': `navigator.mediaDevices.getUserMedia({ video: true }).catch(() => {})`
}

for (const [name, body] of Object.entries(FLOODS)) {
  test(`a loop over ${name} does not flood the main process`, async ({ electronApp, window }) => {
    const servers = serversOf(electronApp)
    await expect(window.getByRole('main')).toBeVisible()
    await servers.start(
      'looper',
      `ultra.addTool('loop', async () => {
        const end = Date.now() + 1000
        let i = 0
        while (Date.now() < end) { i++; try { ${body} } catch {} }
        return i
      })`
    )
    await electronApp.evaluate(({ BrowserWindow, session }) => {
      const { webContents } = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.session !== session.defaultSession)!
      const messages: string[] = []
      webContents.on('console-message', ({ message }) => messages.push(message))
      Object.assign(globalThis, { messages })
    })
    const before = await mainProcessMb(electronApp)
    const began = Date.now()
    const result = await servers.call('looper', 'loop')
    expect(result).toEqual({ ok: true, value: expect.any(Number) })
    expect((result as { value: number }).value).toBeGreaterThan(10)
    expect(await window.evaluate(async () => (await self.ultra.artifacts.list()).length)).toBe(0)
    expect(Date.now() - began).toBeLessThan(2_000)
    expect((await mainProcessMb(electronApp)) - before).toBeLessThan(30)
    expect(await electronApp.evaluate(() => (globalThis as unknown as { messages: string[] }).messages.length)).toBe(0)
  })
}

// A change of the storage is the one message that a program can send to the main
// process between two calls, so a program can loop over it. The page refuses
// what is too much, and the main process takes the rest one step at a time.
const PREPARE_STORAGE = `
  const large = '字'.repeat(999_000)
  const ready = (async () => {
    await ultra.storage.set('small', 1)
    for (let i = 0; i < 4; i++) await ultra.storage.set('large ' + i, large)
    await Promise.all(Array.from({ length: 9_000 }, (_, i) => ultra.storage.set('key ' + i, i)))
  })()`
const STORAGE_LOOPS = {
  'small reads': `await ultra.storage.get('small')`,
  'large reads': `await ultra.storage.get('large ' + (i % 4))`,
  lists: `await ultra.storage.list()`,
  'large changes': `await ultra.storage.set('large ' + (i % 4), large)`,
  'small changes that nobody awaits 1': `ultra.storage.set('small', i).catch(() => {}); if (i % 1_000 === 0) await new Promise((resolve) => setTimeout(resolve))`,
  'large changes that nobody awaits 1': `ultra.storage.set('large ' + (i % 4), large).catch(() => {}); if (i % 10 === 0) await new Promise((resolve) => setTimeout(resolve))`,
  'small changes that nobody awaits 2': `ultra.storage.set('small', i).catch(() => {}); if (i % 1_000 === 0) await new Promise((resolve) => setTimeout(resolve))`,
  'large changes that nobody awaits 2': `ultra.storage.set('large ' + (i % 4), large).catch(() => {}); if (i % 10 === 0) await new Promise((resolve) => setTimeout(resolve))`,
  'small changes that nobody awaits 3': `ultra.storage.set('small', i).catch(() => {}); if (i % 1_000 === 0) await new Promise((resolve) => setTimeout(resolve))`,
  'large changes that nobody awaits 3': `ultra.storage.set('large ' + (i % 4), large).catch(() => {}); if (i % 10 === 0) await new Promise((resolve) => setTimeout(resolve))`,
  'small changes that nobody awaits 4': `ultra.storage.set('small', i).catch(() => {}); if (i % 1_000 === 0) await new Promise((resolve) => setTimeout(resolve))`,
  'large changes that nobody awaits 4': `ultra.storage.set('large ' + (i % 4), large).catch(() => {}); if (i % 10 === 0) await new Promise((resolve) => setTimeout(resolve))`,
  'small changes that nobody awaits 5': `ultra.storage.set('small', i).catch(() => {}); if (i % 1_000 === 0) await new Promise((resolve) => setTimeout(resolve))`,
  'large changes that nobody awaits 5': `ultra.storage.set('large ' + (i % 4), large).catch(() => {}); if (i % 10 === 0) await new Promise((resolve) => setTimeout(resolve))`,
  'changes that are too large': `await ultra.storage.set('small', large + large).catch(() => {})`
}

for (const [name, body] of Object.entries(STORAGE_LOOPS)) {
  test(`a loop over ${name} of the storage does not flood the main process`, async ({ electronApp, window }) => {
    const servers = serversOf(electronApp)
    await expect(window.getByRole('main')).toBeVisible()
    await servers.start('idle', COUNTER_SERVER)
    await servers.call('idle', 'add', { by: 1 })
    await servers.start(
      'looper',
      `${PREPARE_STORAGE}
      let i = 0
      let stop = false
      ultra.addTool('prepare', () => ready)
      ultra.addTool('loop', () => { void (async () => { while (!stop) { i++; ${body} } })() })
      ultra.addTool('stop', () => { stop = true; return i })`
    )
    expect(await servers.call('looper', 'prepare')).toEqual({ ok: true, value: null })
    const before = await mainProcessMb(electronApp)

    // PROBE: timeline of the main process.
    const t0 = Date.now()
    await electronApp.evaluate(({ app, BrowserWindow, session }, t0) => {
      const { PerformanceObserver } = process.getBuiltinModule('node:perf_hooks') as typeof import('node:perf_hooks')
      const probe = { lags: [] as number[][], gcs: [] as number[][], steps: [] as number[][], events: [] as (string | number)[][], serverMb: [] as number[][] }
      setInterval(() => {
        const mb = Math.max(0, ...app.getAppMetrics().filter(({ type }) => type !== 'Browser').map(({ memory }) => memory.workingSetSize / 1024))
        probe.serverMb.push([Date.now() - t0, Math.round(mb)])
      }, 100)
      Object.assign(globalThis, { probe })
      const rel = () => Date.now() - t0
      let last = performance.now()
      setInterval(() => {
        const now = performance.now()
        const lag = now - last - 5
        if (lag > 10) probe.lags.push([rel(), Math.round(lag)])
        last = now
      }, 5)
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) if (entry.duration > 5) probe.gcs.push([rel(), Math.round(entry.duration), (entry as unknown as { detail: { kind: number } }).detail?.kind ?? -1])
      }).observe({ entryTypes: ['gc'] })
      const win = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.session !== session.defaultSession)!
      const wc = win.webContents
      wc.once('render-process-gone', () => probe.events.push(['gone', rel()]))
      win.once('closed', () => probe.events.push(['closed', rel()]))
      const execute = wc.executeJavaScript.bind(wc)
      wc.executeJavaScript = async (code: string) => {
        const began = rel()
        const result = (await execute(code)) as unknown
        if (Array.isArray(result)) probe.steps.push([began, rel(), result.length])
        return result
      }
    }, t0)

    // The loop runs on after the answer, so no time limit ends it.
    expect(await servers.call('looper', 'loop')).toEqual({ ok: true, value: null })
    const waits: number[] = []
    const samples: number[][] = []
    const testLags: number[][] = []
    let lastTick = performance.now()
    const lagTimer = setInterval(() => {
      const now = performance.now()
      if (now - lastTick - 5 > 10) testLags.push([Date.now() - t0, Math.round(now - lastTick - 5)])
      lastTick = now
    }, 5)
    ;(globalThis as unknown as { psCalls?: number[][] }).psCalls = []
    const end = Date.now() + 6_000
    while (Date.now() < end) {
      const began = performance.now()
      const at = Date.now() - t0
      const inner = await window.evaluate(async () => { const b = performance.now(); await self.ultra.artifacts.list(); return Math.round(performance.now() - b) })
      const ms = Math.round(performance.now() - began)
      waits.push(ms)
      samples.push([at, ms, inner])
      await window.waitForTimeout(50)
    }
    const probe = await electronApp.evaluate(() => (globalThis as unknown as { probe: unknown }).probe)
    clearInterval(lagTimer)
    const psCalls = ((globalThis as unknown as { psCalls?: number[][] }).psCalls ?? []).map(([at, ms]) => [at! - t0, ms])
    const os = process.getBuiltinModule('node:os') as typeof import('node:os')
    console.log('PROBE ' + JSON.stringify({ cpus: os.cpus().length, totalMb: Math.round(os.totalmem() / 2 ** 20), freeMb: Math.round(os.freemem() / 2 ** 20), samples, testLags, psCalls, probe }))
    const highest = await highestMainProcessMb(electronApp)
    const looper = await inService(electronApp, 'read', 'looper')
    const reason = looper.ok && 'reason' in looper.value ? looper.value.reason : undefined
    const { value: turns } = (await servers.call('looper', 'stop')) as { value: number }
    console.log(JSON.stringify({ turns, reason, beforeMb: Math.round(before), slowestAnswerOfTheAppMs: Math.max(...waits) }))

    // A program that never waits fills its own memory with its requests, and ends.
    if (reason !== undefined) expect(reason).toBe('The server used more than 512 MB of memory.')
    else expect(turns).toBeGreaterThan(10)
    expect(highest - before).toBeLessThan(200)
    expect(Math.max(...waits)).toBeLessThan(300)
    // A server that did nothing keeps its memory.
    expect(await servers.call('idle', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 2 } })
  })
}

test('a loop of changes between two calls gets slow, and a call after it is as fast as before', async ({ electronApp, window }) => {
  test.setTimeout(60_000)
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start(
    'looper',
    `${PREPARE_STORAGE}
    let i = 0
    let stop = false
    ultra.addTool('prepare', () => ready)
    ultra.addTool('loop', () => { void (async () => { while (!stop) { await ultra.storage.set('large ' + (i % 4), large); i++ } })() })
    ultra.addTool('stop', () => { stop = true })
    ultra.addTool('write', async () => { for (let k = 0; k < 50; k++) await ultra.storage.set('small', k); return i })`
  )
  expect(await servers.call('looper', 'prepare')).toEqual({ ok: true, value: null })
  const write = async () => {
    const began = performance.now()
    const result = await servers.call('looper', 'write')
    return { result, ms: Math.round(performance.now() - began) }
  }
  const before = await write()

  /** The writes of the file, seen from outside: a call would let the loop go on. */
  const writesIn = async (ms: number) => {
    const file = join(await electronApp.evaluate(({ app }) => app.getPath('userData')), 'servers', 'looper', 'storage.json')
    const seen = new Set<number>()
    const end = Date.now() + ms
    while (Date.now() < end) {
      seen.add((await stat(file)).ino)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    return seen.size - 1
  }
  await servers.call('looper', 'loop')
  const fast = await writesIn(2_000)
  await window.waitForTimeout(12_000)
  const slow = await writesIn(4_000)
  const during = await write()
  await servers.call('looper', 'stop')
  const after = await write()
  console.log(JSON.stringify({ writesIn2SecondsAtFirst: fast, writesIn4SecondsAfter14: slow, callBeforeMs: before.ms, callDuringTheLoopMs: during.ms, callAfterMs: after.ms }))

  expect(slow).toBeLessThan(10)
  expect(fast).toBeGreaterThan(2 * slow)
  expect(during.result).toMatchObject({ ok: true })
  expect(after.result).toMatchObject({ ok: true })
  // The disk itself gets slower after gigabytes of writes. With the pace of the loop, this call takes more than a minute.
  expect(after.ms).toBeLessThan(4 * before.ms + 500)
})

test('an update, an import and a restore during a flood of changes leave exactly the data that they should', async ({ electronApp, window, userDataDir }) => {
  test.setTimeout(60_000)
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  const code = `
    const large = 'x'.repeat(900_000)
    let i = 0
    const send = () => {
      for (let k = 0; k < 20; k++) ultra.storage.set('small ' + k, i++).catch(() => {})
      ultra.storage.set('large ' + (i % 4), large + i).catch(() => {})
    }
    ultra.addTool('flood', () => { setInterval(send, 1) })`
  await servers.start('flooder', code)
  const file = (name: string) => join(userDataDir, 'servers', 'flooder', name)
  const read = async (name: string) => new Map(Object.entries(JSON.parse(await readFile(name, 'utf8')) as Record<string, string>))
  const same = async (name: string, expected: Map<string, string>) => {
    // Not one large comparison: its message would hold megabytes.
    const present = await read(name)
    return present.size === expected.size && [...expected].every(([key, json]) => present.get(key) === json)
  }
  const exported = join(userDataDir, 'export.json')
  await writeFile(exported, JSON.stringify({ format: 'ultra-desktop-local-server-storage-1', entries: { only: '1' } }))

  // The new program changes nothing until the next call of "flood".
  const flood = async () => {
    expect(await servers.call('flooder', 'flood')).toEqual({ ok: true, value: null })
    await window.waitForTimeout(400)
  }
  for (let round = 0; round < 4; round++) {
    await flood()
    expect((await agentTool(electronApp, 'server_update', { id: 'flooder', code: `${code}\n// ${round}` })).text).toContain('"state":"running"')
    const snapshot = await read(file('snapshot.json'))
    expect(snapshot.size).toBeGreaterThan(20)
    expect(await same(file('storage.json'), snapshot), `after update ${round}`).toBe(true)
    await window.waitForTimeout(300)
    expect(await same(file('storage.json'), snapshot), `later after update ${round}`).toBe(true)

    await flood()
    expect(await inService(electronApp, 'importData', 'flooder', exported)).toMatchObject({ ok: true, value: { state: 'running' } })
    await window.waitForTimeout(300)
    expect(await same(file('storage.json'), new Map([['only', '1']])), `after import ${round}`).toBe(true)

    await flood()
    expect(await inService(electronApp, 'restoreData', 'flooder')).toMatchObject({ ok: true, value: { state: 'running' } })
    await window.waitForTimeout(300)
    expect(await same(file('storage.json'), snapshot), `after restore ${round}`).toBe(true)
  }
})

// All of these texts have the same length. The lists and the objects take many times more memory when the main process
// builds them: the watchdog ended all servers when it kept them until the end of each call.
const ARGUMENTS = {
  text: `"${'字'.repeat(999_000)}"`,
  'empty lists': `[${Array(333_000).fill('[]').join(',')}]`,
  'empty objects': `[${Array(333_000).fill('{}').join(',')}]`
}

for (const [name, value] of Object.entries(ARGUMENTS)) {
  test(`the largest arguments that can wait for 11 servers, made of ${name}, do not end a server`, { tag: MANY_SERVERS }, async ({ electronApp, window }) => {
    test.setTimeout(60_000)
    const servers = serversOf(electronApp)
    await expect(window.getByRole('main')).toBeVisible()
    const ids = Array.from({ length: 11 }, (_, i) => `server-${i}`)
    for (const id of ids) {
      await servers.start(id, `let calls = 0\nultra.addTool('wait', async ({ ms }) => { calls++; await new Promise((resolve) => setTimeout(resolve, ms)); return calls })`)
      await servers.call(id, 'wait', { ms: 0 })
    }
    const before = await mainProcessMb(electronApp)

    const answers = await electronApp.evaluate(
      async ({ app }, { ids, value }) => {
        const load = process.getBuiltinModule('node:module').createRequire(`${app.getAppPath()}/`)
        const { localServers } = load('./out/main/index.js') as typeof import('../src/main/index')
        const message = `{"ms":2500,"value":${value}}`
        const calls = ids.map(async (id) => {
          const server = await localServers.read(id)
          if (!server.ok) throw new Error(server.error.kind)
          const { version } = server.value
          const send = (args: string) => localServers.callTool(id, { tool: 'wait', args, version })
          // As a caller that parsed a message of its own for each call, and keeps only the text of the arguments.
          return Promise.all([send(JSON.stringify(JSON.parse(message))), send(JSON.stringify(JSON.parse(message))), send(`{"text":"${'x'.repeat(3_000)}"}`)])
        })
        return (await Promise.all(calls)).flat().map((result) => (result.ok ? result.json : result.message))
      },
      { ids, value }
    )
    const highest = await highestMainProcessMb(electronApp)
    console.log(JSON.stringify({ openArguments: name, beforeMb: Math.round(before), highestMb: Math.round(highest) }))

    const full = 'The arguments of the calls that did not end yet are together longer than 2,000,000 characters. Wait for one of them.'
    // The program counted in memory, so no server ended.
    expect(answers).toEqual(ids.flatMap(() => ['2', '3', full]))
    expect(highest - before).toBeLessThan(200)
  })
}

test('the page refuses storage requests that are too many or too large, and they never reach the main process', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start(
    'sender',
    `const outcome = (requests) => Promise.allSettled(requests).then((results) => {
      const messages = results.filter(({ status }) => status === 'rejected').map(({ reason }) => reason.message)
      return { stored: results.length - messages.length, refused: messages.length, messages: [...new Set(messages)] }
    })
    ultra.addTool('one', () => ultra.storage.set('one', 1))
    ultra.addTool('many', () => outcome(Array.from({ length: 10_050 }, (_, i) => ultra.storage.set('key ' + (i % 100), i))))
    ultra.addTool('long', () => outcome(Array.from({ length: 50 }, () => ultra.storage.set('long', 'x'.repeat(900_000)))))
    ultra.addTool('wide', () => outcome([ultra.storage.set('wide', 'x'.repeat(1_000_000)), ultra.storage.set('k'.repeat(201), 1), ultra.storage.set('', 1), ultra.storage.set(1, 1)]))`
  )
  // The main process works on the first requests while the others still arrive. How many wait then depends on the
  // speed of the machine. So the page holds each step until it took all requests of the call, as a slow disk would.
  await inServerPage(
    electronApp,
    `(() => {
      let taken = 0
      let target = 0
      let release = () => {}
      let allTaken = Promise.resolve()
      const post = Worker.prototype.postMessage
      // The next message of the page to its Worker shows the Worker.
      Worker.prototype.postMessage = function (message) {
        Worker.prototype.postMessage = post
        // This listener runs after the one of the page, so the page has the request.
        this.addEventListener('message', () => ++taken >= target && release())
        return post.call(this, message)
      }
      const nextStorageStep = window.nextStorageStep
      window.nextStorageStep = async (answers) => {
        await allTaken
        return nextStorageStep(answers)
      }
      window.holdStepsFor = (requests) => {
        target = taken + requests
        allTaken = new Promise((resolve) => (release = resolve))
      }
    })()`
  )
  // Everything that the main process takes from the page passes here.
  await electronApp.evaluate(({ BrowserWindow, session }) => {
    const { webContents } = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.session !== session.defaultSession)!
    const executeJavaScript = webContents.executeJavaScript.bind(webContents)
    const steps: { changes: number; length: number }[] = []
    webContents.executeJavaScript = async (code: string) => {
      const result = (await executeJavaScript(code)) as unknown
      if (Array.isArray(result)) steps.push({ changes: result.length, length: JSON.stringify(result).length })
      return result
    }
    Object.assign(globalThis, { steps })
  })
  const takeSteps = () => electronApp.evaluate(() => (globalThis as unknown as { steps: { changes: number; length: number }[] }).steps.splice(0))
  // The main process asked for the first step before the counter existed.
  await servers.call('sender', 'one')

  type Outcome = { ok: true; value: { stored: number; refused: number; messages: string[] } }
  const tooMany = 'Too many storage requests wait. The limit is 10,000 requests and 5,000,000 characters. Await some of them first.'
  // The first request is in the step that the main process holds. 9,999 more wait in the page.
  await inServerPage(electronApp, 'holdStepsFor(10_050)')
  const many = (await servers.call('sender', 'many')) as Outcome
  expect(many).toEqual({ ok: true, value: { stored: 10_000, refused: 50, messages: [tooMany] } })
  const manySteps = await takeSteps()
  expect(manySteps.reduce((sum, { changes }) => sum + changes, 0)).toBe(many.value.stored)
  expect(Math.max(...manySteps.map(({ changes }) => changes))).toBeLessThanOrEqual(1_000)

  // 50 values of 900,000 characters are far more than the limit for all requests that wait. Each request counts
  // 900,006 characters, so 5 of them fit.
  await inServerPage(electronApp, 'holdStepsFor(50)')
  const long = (await servers.call('sender', 'long')) as Outcome
  expect(long).toEqual({ ok: true, value: { stored: 5, refused: 45, messages: [tooMany] } })
  const longSteps = await takeSteps()
  expect(longSteps.reduce((sum, { changes }) => sum + changes, 0)).toBe(long.value.stored)
  expect(Math.max(...longSteps.map(({ length }) => length))).toBeLessThan(5_100_000)

  const badKey = 'A storage key is a text of 1 to 200 characters.'
  const tooLarge = 'The value of "wide" has 1,000,002 characters as JSON. The limit is 1,000,000. Split it over several keys.'
  expect(await servers.call('sender', 'wide')).toEqual({ ok: true, value: { stored: 0, refused: 4, messages: [tooLarge, badKey] } })
  expect(await takeSteps()).toEqual([])
})

// Both answers are below the limit for the length of an answer. The first one
// is small as text and large as data: when the main process parsed it, five of
// them ended each other server.
const ANSWERS = {
  'millions of empty lists': 'Array.from({ length: 1_600_000 }, () => [])',
  'a text of five million characters': `'字'.repeat(4_900_000)`
}

for (const [name, value] of Object.entries(ANSWERS)) {
  test(`answers with ${name} do not end another server`, async ({ electronApp, window }) => {
    const servers = serversOf(electronApp)
    await expect(window.getByRole('main')).toBeVisible()
    await servers.start('idle', COUNTER_SERVER)
    await servers.call('idle', 'add', { by: 1 })
    await servers.start('large', `const value = ${value}; ultra.addTool('get', () => value)`)
    const before = await mainProcessMb(electronApp)

    // The answers stay in the main process, as in the app. Playwright would parse them there on their way to this test.
    const calls = 40
    const lengths = await electronApp.evaluate(async ({ app }, count) => {
      const load = process.getBuiltinModule('node:module').createRequire(`${app.getAppPath()}/`)
      const { localServers } = load('./out/main/index.js') as typeof import('../src/main/index')
      const server = await localServers.read('large')
      if (!server.ok) throw new Error(server.error.kind)
      const lengths: (number | string)[] = []
      for (let i = 0; i < count; i++) {
        const result = await localServers.callTool('large', { tool: 'get', args: '{}', version: server.value.version })
        lengths.push(result.ok ? result.json.length : result.message)
      }
      return lengths
    }, calls)
    const highest = await highestMainProcessMb(electronApp)

    expect(new Set(lengths)).toEqual(new Set([expect.any(Number)]))
    expect(Number(lengths[0])).toBeGreaterThan(4_700_000)
    expect(highest - before).toBeLessThan(200)
    expect(await servers.call('idle', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 2 } })
  })
}

test('a program that fills its memory ends at the limit, and the next call succeeds', async ({ electronApp, window, userDataDir }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  const tooMuch = { ok: false, message: 'The server used more than 512 MB of memory.' }
  const code = `
    ultra.addTool('fill', () => { const kept = []; for (;;) kept.push(new Uint8Array(1_000_000).fill(1)) })
    ultra.addTool('import', () => { for (let i = 0; ; i++) import('https://x.invalid/' + i) })
    ultra.addTool('ok', () => 'ok')`
  await storeCode(userDataDir, await createServer(electronApp, 'hoarder', '0', toolsIn(code)), code)
  expect(await approve(electronApp, 'hoarder')).toMatchObject({ state: 'running' })
  for (const tool of ['fill', 'import']) {
    expect(await servers.call('hoarder', tool), tool).toEqual(tooMuch)
    expect(await servers.call('hoarder', 'ok'), tool).toEqual({ ok: true, value: 'ok' })
  }
})

/** Approves a server whose program never ends its start, and does not wait for that start. */
const approveWithoutWait = async (app: ElectronApplication, id: string): Promise<void> => {
  const before = (await serverWindows(app)).length
  approve(app, id).catch(() => undefined)
  await expect.poll(async () => (await serverWindows(app)).length).toBe(before + 1)
}

test('servers that fail or hang at the start of the app do not hold the app window or another server', async ({ electronApp: first, window: firstWindow, launcher }) => {
  await expect(firstWindow.getByRole('main')).toBeVisible()
  await serversOf(first).start('good', COUNTER_SERVER)
  await serversOf(first).start('broken', `throw new Error('No luck.')\n${COUNTER_SERVER}`)
  const hanging = await createServer(first, 'hanging', `${COUNTER_SERVER}\nfor (;;);`)
  await approveWithoutWait(first, hanging)
  await first.close()

  const app = await launcher.launch()
  limitAppMemory(app)
  const window = await app.firstWindow()
  const events = await eventsIn(window)
  await expect(window.getByRole('main')).toBeVisible()
  const message = window.getByRole('textbox', { name: 'Message to the agent' })
  await message.fill('The window takes text')
  await expect(message).toHaveValue('The window takes text')
  expect(await serversOf(app).call('good', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 1 } })
  // All of this happened while the third server still hung.
  expect((await events()).filter(({ id }) => id === hanging)).toEqual([])

  expect(await inService(app, 'read', 'broken')).toMatchObject({ ok: true, value: { state: 'error', reason: 'Uncaught Error: No luck. (line 1)' } })
  expect(await inService(app, 'read', hanging)).toMatchObject({ ok: true, value: { state: 'error', reason: 'The server did not answer within 10 seconds.' } })
  expect(await serversOf(app).call('good', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 2 } })
  console.log(JSON.stringify({ secondStartHighestMainProcessMb: Math.round(await highestMainProcessMb(app)) }))
})

test('an argument that holds the check of the schema ends only its server', async ({ electronApp, window }) => {
  await expect(window.getByRole('main')).toBeVisible()
  const servers = serversOf(electronApp)
  const code = `ultra.addTool('match', () => 'matched')`
  const [match] = toolsIn(code)
  // The time for this pattern doubles with each letter.
  const id = await createServer(electronApp, 'matcher', code, [{ ...match!, inputSchema: { type: 'object', properties: { text: { type: 'string', pattern: '^(a+)+$' } } } }])
  await approve(electronApp, id)
  await servers.start('other', COUNTER_SERVER)

  const began = Date.now()
  const hanging = servers.call(id, 'match', { text: `${'a'.repeat(60)}!` })
  expect(await window.evaluate(async () => (await self.ultra.artifacts.list()).length)).toBe(0)
  expect(await servers.call('other', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 1 } })
  expect(Date.now() - began).toBeLessThan(5_000)
  expect(await hanging).toEqual({ ok: false, message: 'The server did not answer within 10 seconds.' })
  expect(await servers.call(id, 'match', { text: 'aaa' })).toEqual({ ok: true, value: 'matched' })
})

const OVERLOADED = 'The app ended all local servers, because its main process was overloaded.'

// The next tests start in the page or in the main process and not in the
// program, because no program that we know floods the main process. They stand
// for a way that we do not know.
test('the watchdog ends a server that fills the memory of the main process', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start('counter', COUNTER_SERVER)
  const [server] = await serverWindows(electronApp)
  const before = await mainProcessMb(electronApp)
  inServerPage(electronApp, `for (;;) new Blob(['x'])`).catch(() => undefined)
  await expect.poll(() => processRuns(server!.pid), { timeout: 8_000 }).toBe(false)
  expect((await mainProcessMb(electronApp)) - before).toBeLessThan(700)
  await expect.poll(async () => (await serverWindows(electronApp)).length).toBe(0)
  expect(await inService(electronApp, 'read', 'counter')).toMatchObject({ ok: true, value: { state: 'stopped', reason: OVERLOADED } })
  expect(await servers.call('counter', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 1 } })
})

test('a server that the watchdog ends in its start or in a call says so, and starts again', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start('counter', COUNTER_SERVER)
  const slow = await createServer(electronApp, 'slow', `${COUNTER_SERVER}\nconst end = Date.now() + 4_000; while (Date.now() < end);`)
  const call = servers.call('counter', 'work', { ms: 4_000 })
  const start = approve(electronApp, slow)
  await expect.poll(async () => (await serverWindows(electronApp)).length).toBe(2)
  // The watchdog compares with the memory that it saw before.
  await new Promise((resolve) => setTimeout(resolve, 1_000))
  await electronApp.evaluate(() => {
    Object.assign(globalThis, { held: Buffer.alloc(400 * 1024 * 1024, 1) })
  })

  expect(await call).toEqual({ ok: false, message: OVERLOADED })
  // A failed start would be an error, and no call would start the server again.
  expect(await start).toMatchObject({ state: 'stopped', reason: OVERLOADED })
  expect(await servers.call(slow, 'add', { by: 1 })).toEqual({ ok: true, value: { count: 1 } })
})

test('a server that starts after the watchdog ended the others stays, while the main process still holds the memory', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start('counter', COUNTER_SERVER)
  const [server] = await serverWindows(electronApp)
  // The watchdog compares with the memory that it saw before.
  await new Promise((resolve) => setTimeout(resolve, 1_000))
  await electronApp.evaluate(() => {
    Object.assign(globalThis, { held: Buffer.alloc(400 * 1024 * 1024, 1) })
  })
  await expect.poll(async () => (await serverWindows(electronApp)).map(({ pid }) => pid)).not.toContain(server!.pid)
  expect(await servers.call('counter', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 1 } })
  await new Promise((resolve) => setTimeout(resolve, 1_000))
  expect(await servers.call('counter', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 2 } })
})

test('the watchdog ends a server while the main thread is blocked', async ({ electronApp, window }) => {
  const servers = serversOf(electronApp)
  await expect(window.getByRole('main')).toBeVisible()
  await servers.start('counter', COUNTER_SERVER)
  const [server] = await serverWindows(electronApp)
  const block = (ms: number) =>
    electronApp.evaluate((_electron, duration) => {
      const end = Date.now() + duration
      while (Date.now() < end);
    }, ms)

  await block(2_000)
  expect(processRuns(server!.pid)).toBe(true)

  let released = false
  const blocked = block(9_000).then(() => (released = true))
  await expect.poll(() => processRuns(server!.pid), { timeout: 8_500 }).toBe(false)
  expect(released).toBe(false)
  await blocked
  await expect.poll(async () => (await serverWindows(electronApp)).length).toBe(0)
  expect(await servers.call('counter', 'add', { by: 1 })).toEqual({ ok: true, value: { count: 1 } })
})
