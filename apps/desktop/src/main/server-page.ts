import { argumentProblem, schemaProblem } from './server-arguments'
import { count, MAX_ANSWER_LENGTH, MAX_CHANGES_IN_ONE_STEP, MAX_KEY_LENGTH, MAX_VALUE_LENGTH, MAX_WAITING_LENGTH, MAX_WAITING_REQUESTS } from './server-limits'
import type { StorageAnswer, StorageChange } from './server-storage'

// Runs in the page of a server and starts the Worker that runs the program.
// The program cannot reach this page, so each limit on what goes from the
// program to the main process is checked here. Two things go there: one answer
// for each call, and the changes of the storage, when the main process asks
// for them. A read of the storage never leaves the process of the server.

export interface ToolCall {
  readonly tool: string
  /** JSON. */
  readonly args: string
}
export type Answer = { readonly ok: true; readonly json: string } | { readonly ok: false; readonly message: string }

type StorageRead = { readonly request: number; readonly op: 'get'; readonly key: string } | { readonly request: number; readonly op: 'list' }
type StorageRequest = StorageRead | StorageChange

/** What the kit in the Worker sends. */
type FromWorker = StorageRequest | Done
type Done =
  | { readonly request?: undefined; readonly ok: true; readonly json?: string; readonly tools?: readonly string[] }
  | { readonly request?: undefined; readonly ok: false; readonly message: unknown }

/** What the kit gets for a storage request. `json` is the value for `get`, or undefined when there is none, and the keys for `list`. */
type ToWorker = StorageAnswer & { readonly json?: string }

declare global {
  interface Window {
    /**
     * `toolsJson` has the tools of the manifest, and `storageJson` the entries of the storage. Both are text, because a
     * script would give a key with the name __proto__ another meaning.
     */
    startWorker(kit: string, toolsJson: string, storageJson: string): void
    /** Runs the program once. */
    load(code: string): Promise<Answer>
    call(request: ToolCall): Promise<Answer>
    /** Takes the answers to the last step, and waits for the next one. */
    nextStorageStep(answers: readonly StorageAnswer[]): Promise<readonly StorageChange[]>
  }
}

const failure = (message: unknown): Answer => ({ ok: false, message: String(message).slice(0, 1_000) })
const isRead = (request: StorageRequest): request is StorageRead => request.op === 'get' || request.op === 'list'
const lengthOf = (request: StorageRequest): number => (request.op === 'list' ? 0 : request.key.length) + (request.op === 'set' ? request.json.length : 0)

window.startWorker = (kit, toolsJson, storageJson) => {
  const tools = JSON.parse(toolsJson) as { readonly name: string; readonly inputSchema: unknown }[]
  const entries = new Map(Object.entries(JSON.parse(storageJson) as Record<string, string>))
  const worker = new Worker(URL.createObjectURL(new Blob([kit])))
  const answerWorker = (answer: ToWorker) => worker.postMessage(answer)
  let done: (answer: Done) => void

  // The requests that wait, in the order of the program, and the step that the main process works on.
  const queue: StorageRequest[] = []
  let step: StorageChange[] = []
  let waitingLength = 0
  let takeStep: ((step: readonly StorageChange[]) => void) | undefined

  function problemOf(request: StorageRequest): string | undefined {
    if (request.op !== 'list' && (typeof request.key !== 'string' || request.key.length < 1 || request.key.length > MAX_KEY_LENGTH)) {
      return `A storage key is a text of 1 to ${MAX_KEY_LENGTH} characters.`
    }
    if (request.op === 'set' && request.json.length > MAX_VALUE_LENGTH) {
      return `The value of "${request.key}" has ${count(request.json.length)} characters as JSON. The limit is ${count(MAX_VALUE_LENGTH)}. Split it over several keys.`
    }
    if (queue.length + step.length >= MAX_WAITING_REQUESTS || waitingLength + lengthOf(request) > MAX_WAITING_LENGTH) {
      return `Too many storage requests wait. The limit is ${count(MAX_WAITING_REQUESTS)} requests and ${count(MAX_WAITING_LENGTH)} characters. Await some of them first.`
    }
    return undefined
  }

  function read(request: StorageRead): void {
    waitingLength -= lengthOf(request)
    answerWorker({ request: request.request, ok: true, json: request.op === 'get' ? entries.get(request.key) : JSON.stringify([...entries.keys()]) })
  }

  /** Works on the queue until a change waits for the main process. So a read sees each change that the program made before it. */
  function goOn(): void {
    if (step.length > 0) return
    const firstChange = queue.findIndex((request) => !isRead(request))
    const reads = queue.splice(0, firstChange === -1 ? queue.length : firstChange) as StorageRead[]
    reads.forEach(read)
    if (!takeStep || queue.length === 0) return
    const nextRead = queue.findIndex(isRead)
    step = queue.splice(0, Math.min(nextRead === -1 ? queue.length : nextRead, MAX_CHANGES_IN_ONE_STEP)) as StorageChange[]
    takeStep(step)
    takeStep = undefined
  }

  worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
    if (data.request === undefined) return done(data)
    const problem = problemOf(data)
    if (problem !== undefined) return answerWorker({ request: data.request, ok: false, message: problem })
    waitingLength += lengthOf(data)
    queue.push(data)
    goOn()
  }

  window.nextStorageStep = (answers) => {
    for (const [index, answer] of answers.entries()) {
      const change = step[index]!
      if (answer.ok && change.op === 'set') entries.set(change.key, change.json)
      if (answer.ok && change.op === 'delete') entries.delete(change.key)
      waitingLength -= lengthOf(change)
      answerWorker(answer)
    }
    step = []
    return new Promise((resolve) => {
      takeStep = resolve
      goOn()
    })
  }

  const ask = (message: string | ToolCall): Promise<Done> =>
    new Promise((resolve) => {
      done = resolve
      // Only the kit gets here. It handles each error of the program itself.
      worker.onerror = ({ message }) => resolve({ ok: false, message })
      worker.postMessage(message)
    })

  window.load = async (code) => {
    for (const { name, inputSchema } of tools) {
      const problem = schemaProblem(name, inputSchema)
      if (problem !== undefined) return failure(problem)
    }
    const answer = await ask(code)
    if (!answer.ok) return failure(answer.message)
    const added = new Set(answer.tools)
    const declared = new Set(tools.map(({ name }) => name))
    const missing = tools.find(({ name }) => !added.has(name))
    if (missing) {
      return failure(`The manifest lists the tool ${missing.name}, but the program does not add it. Add it with ultra.addTool at the top level of the program, before any await.`)
    }
    const extra = [...added].find((name) => !declared.has(name))
    if (extra !== undefined) return failure(`The program adds the tool ${extra}, but the manifest does not list it.`)
    return { ok: true, json: 'null' }
  }

  window.call = async (request) => {
    const { name, inputSchema } = tools.find(({ name }) => name === request.tool)!
    let args: unknown
    try {
      args = JSON.parse(request.args)
    } catch {
      return failure(`The arguments for the tool ${name} are not JSON.`)
    }
    const problem = argumentProblem(name, inputSchema, args)
    if (problem !== undefined) return failure(problem)
    const answer = await ask(request)
    if (!answer.ok) return failure(answer.message)
    const { json = 'null' } = answer
    return json.length > MAX_ANSWER_LENGTH ? failure(`The answer is longer than ${count(MAX_ANSWER_LENGTH)} characters.`) : { ok: true, json }
  }
}
