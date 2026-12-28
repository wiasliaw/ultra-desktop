// Runs first in the Worker of a server. It takes away each global that is not
// in the lists below, and only then evaluates the program. Most globals of a
// Worker send messages to the main process of the app, for example console,
// Blob, BroadcastChannel, permission queries and nested Workers. A loop over
// one of them fills the queue of the main process until the app window stops.
;(() => {
  'use strict'
  const scope = globalThis
  const { parse, stringify } = JSON
  const { keys } = Object
  const { eval: evaluate, setTimeout, setInterval } = scope
  const post = scope.postMessage.bind(scope)
  const listen = scope.addEventListener.bind(scope)
  const tools = Object.create(null)

  const messageOf = (error) => {
    try {
      return `${error instanceof Error ? error.message : error}`
    } catch {
      return 'The tool failed with a value that has no message.'
    }
  }

  let loadProblem
  let loaded = false
  const load = (code) => {
    // An error of the program leaves this function and goes to the error
    // listener, which knows its line. So the answer comes from the next task.
    setTimeout(() => {
      // The app compares the tools with the manifest once, so the list ends here.
      loaded = true
      post(loadProblem === undefined ? { ok: true, tools: keys(tools) } : { ok: false, message: loadProblem })
    })
    evaluate(code)
  }
  const call = async ({ tool, args }) => {
    const handler = tools[tool]
    if (!handler) return post({ ok: false, message: `This server has no tool ${tool}.` })
    try {
      post({ ok: true, json: stringify(await handler(parse(args))) ?? 'null' })
    } catch (error) {
      post({ ok: false, message: messageOf(error) })
    }
  }

  // The page and the main process check and answer each request. This side only
  // remembers who waits.
  const waiting = new Map()
  let lastRequest = 0
  const ask = (op, key, json) =>
    new Promise((resolve, reject) => {
      const request = ++lastRequest
      post({ request, op, key, json })
      waiting.set(request, { resolve, reject })
    })
  const answered = ({ request, ok, json, message }) => {
    const { resolve, reject } = waiting.get(request)
    waiting.delete(request)
    if (ok) resolve(json)
    else reject(new Error(message))
  }
  const storage = {
    async get(key) {
      const json = await ask('get', key)
      return json === undefined ? undefined : parse(json)
    },
    async set(key, value) {
      const json = stringify(value)
      if (json === undefined) throw new TypeError('The value is not a JSON value. To remove a key, call ultra.storage.delete.')
      await ask('set', key, json)
    },
    async delete(key) {
      await ask('delete', key)
    },
    async list() {
      return parse(await ask('list')).sort()
    }
  }

  const withFunction =
    (timer) =>
    (run, ...rest) => {
      if (typeof run !== 'function') throw new TypeError('A timer needs a function.')
      return timer(run, ...rest)
    }
  const nothing = () => undefined
  const provided = {
    ultra: Object.freeze({
      addTool(name, handler) {
        if (typeof handler !== 'function') throw new TypeError(`The tool ${name} needs a function.`)
        if (loaded) throw new Error(`The tool ${name} comes too late. Add each tool at the top level of the program, before any await.`)
        tools[name] = handler
      },
      storage: Object.freeze(storage)
    }),
    setTimeout: withFunction(setTimeout),
    setInterval: withFunction(setInterval),
    console: Object.freeze(Object.fromEntries(['debug', 'error', 'info', 'log', 'trace', 'warn'].map((level) => [level, nothing])))
  }
  // The language itself, without the ways to evaluate code: eval, Function and WebAssembly.
  const language = `AggregateError Array ArrayBuffer AsyncDisposableStack Atomics BigInt BigInt64Array BigUint64Array Boolean DataView Date
    DisposableStack Error EvalError FinalizationRegistry Float16Array Float32Array Float64Array Infinity Int16Array Int32Array Int8Array Intl
    Iterator JSON Map Math NaN Number Object Promise Proxy RangeError ReferenceError Reflect RegExp Set String SuppressedError Symbol SyntaxError
    Temporal TypeError URIError Uint16Array Uint32Array Uint8Array Uint8ClampedArray WeakMap WeakRef WeakSet decodeURI decodeURIComponent
    encodeURI encodeURIComponent escape globalThis isFinite isNaN parseFloat parseInt undefined unescape`
  const pure = 'TextDecoder TextEncoder URL URLSearchParams atob btoa clearInterval clearTimeout queueMicrotask structuredClone'
  // Two numbers that a script cannot delete.
  const constants = 'PERSISTENT TEMPORARY'
  const kept = new Set(`${language} ${pure} ${constants}`.split(/\s+/))

  delete URL.createObjectURL
  delete URL.revokeObjectURL
  for (let target = scope; target !== Object.prototype; target = Object.getPrototypeOf(target)) {
    for (const key of Reflect.ownKeys(target)) {
      if (!kept.has(key)) delete target[key]
    }
  }
  // Each kind of function leads to a constructor that evaluates code.
  for (const { constructor } of [() => {}, async () => {}, function* () {}, async function* () {}]) delete constructor.prototype.constructor
  Object.defineProperties(scope, Object.getOwnPropertyDescriptors(provided))

  // Chromium reports an error that nothing handles to the console of the main process.
  listen('error', (event) => {
    event.preventDefault()
    loadProblem ??= `${event.message} (line ${event.lineno})`
  })
  listen('unhandledrejection', (event) => event.preventDefault())
  // The last step. A global that does not go away throws above, and then no program ever runs.
  // The first message is the program, and each later one is a call or the answer to a request.
  let receive = (code) => {
    receive = call
    load(code)
  }
  listen('message', ({ data }) => (data.request === undefined ? receive(data) : answered(data)))
})()
