import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { isMissingFile, replaceFile, replaceFileWithParts } from './files'
import { count, MAX_CHANGES_IN_ONE_STEP, MAX_KEY_LENGTH, MAX_STORAGE_KEYS, MAX_VALUE_LENGTH, MAX_WAITING_LENGTH, STORAGE_CAPACITY } from './server-limits'
import type { Result } from './server-store'

/**
 * The data of one server, by key. Each value is the JSON text that the program
 * made. The main process never parses it: a text of a few megabytes can hold
 * millions of values, and the memory for them ends the other servers.
 */
export type Entries = ReadonlyMap<string, string>

const KeySchema = z.string().min(1).max(MAX_KEY_LENGTH)
const request = z.int()
const StorageChangeSchema = z.discriminatedUnion('op', [
  z.object({ request, op: z.literal('set'), key: KeySchema, json: z.string().max(MAX_VALUE_LENGTH) }),
  z.object({ request, op: z.literal('delete'), key: KeySchema })
])
/** What the main process takes from a program in one step. The page keeps the same limits, but the main process trusts no page. */
const StorageStepSchema = z
  .array(StorageChangeSchema)
  .min(1)
  .max(MAX_CHANGES_IN_ONE_STEP)
  .refine((changes) => changes.reduce((sum, change) => sum + change.key.length + (change.op === 'set' ? change.json.length : 0), 0) <= MAX_WAITING_LENGTH)

export type StorageChange = z.infer<typeof StorageChangeSchema>
export type StorageAnswer = { readonly request: number; readonly ok: true } | { readonly request: number; readonly ok: false; readonly message: string }

/** The storage of one server while its program runs. The page of the server has a copy and answers each read from it. */
export interface ServerStorage {
  /** The entries as the text of one JSON object. */
  json(): Promise<string>
  /**
   * Makes the changes of one step from a page. All of them share one write of the file, and each one is on the disk
   * before its answer goes out. Rejects a step that no page of the app sends. Two steps must not run at the same time.
   */
  change(step: unknown): Promise<StorageAnswer[]>
}

/** One entry as the bytes of its place in the file. Each change writes the whole file, and must not encode all of it again. */
interface EncodedEntry {
  readonly length: number
  readonly bytes: Uint8Array
}

const encode = (key: string, json: string): EncodedEntry => ({
  length: key.length + json.length,
  bytes: Buffer.from(`${JSON.stringify(key)}:${JSON.stringify(json)}`)
})
const [OPEN, COMMA, CLOSE] = ['{', ',', '}\n'].map((text) => Buffer.from(text)) as [Buffer, Buffer, Buffer]

const FULL = `The storage is full. It holds at most ${count(MAX_STORAGE_KEYS)} keys and ${count(STORAGE_CAPACITY)} characters of keys and JSON values. Delete something first.`

export async function openStorage(path: string, log: Pick<Console, 'warn'>): Promise<Result<ServerStorage, string>> {
  const stored = await readStorage(path)
  if (!stored?.ok) return stored ?? { ok: false, error: 'The storage file is missing.' }
  let entries: ReadonlyMap<string, EncodedEntry> = new Map([...stored.value].map(([key, json]) => [key, encode(key, json)]))
  let length = lengthOf(stored.value)

  return {
    ok: true,
    value: {
      json: () => readFile(path, 'utf8'),

      async change(step) {
        const changes = StorageStepSchema.parse(step)
        const next = new Map(entries)
        let nextLength = length
        const answers = changes.map((change): StorageAnswer => {
          const { request, key } = change
          const old = next.get(key)
          const without = nextLength - (old?.length ?? 0)
          if (change.op === 'delete') {
            next.delete(key)
            nextLength = without
            return { request, ok: true }
          }
          const entry = encode(key, change.json)
          if (without + entry.length > STORAGE_CAPACITY || (!old && next.size >= MAX_STORAGE_KEYS)) return { request, ok: false, message: FULL }
          next.set(key, entry)
          nextLength = without + entry.length
          return { request, ok: true }
        })
        try {
          const parts = [...next.values()].flatMap(({ bytes }, index) => (index === 0 ? [bytes] : [COMMA, bytes]))
          await replaceFileWithParts(path, [OPEN, ...parts, CLOSE])
        } catch (error) {
          log.warn(`could not write the storage ${path}: ${String(error)}`)
          // The program gets no path, because a path holds the name of the user.
          const message = `The app could not write the storage (${codeOf(error)}).`
          return changes.map(({ request }) => ({ request, ok: false, message }))
        }
        entries = next
        length = nextLength
        return answers
      }
    }
  }
}

/** Undefined when the file does not exist. */
export function readStorage(path: string): Promise<Result<Entries, string> | undefined> {
  return readEntries(path, entriesOf)
}

export async function writeStorage(path: string, entries: Entries): Promise<void> {
  await replaceFile(path, `${JSON.stringify(Object.fromEntries(entries))}\n`)
}

const EXPORT_FORMAT = 'ultra-desktop-local-server-storage-1'

/** Writes a file at a path that the user chose. An error leaves the file that is there now. */
export async function writeExport(path: string, entries: Entries): Promise<Result<undefined, string>> {
  const tempPath = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(tempPath, `${JSON.stringify({ format: EXPORT_FORMAT, entries: Object.fromEntries(entries) }, null, 2)}\n`, { flush: true })
    await rename(tempPath, path)
    return { ok: true, value: undefined }
  } catch (error) {
    await rm(tempPath, { force: true })
    return { ok: false, error: `The app could not write the file (${codeOf(error)}).` }
  }
}

export async function readExport(path: string): Promise<Result<Entries, string>> {
  const entries = await readEntries(path, (file) =>
    isObject(file) && file.format === EXPORT_FORMAT ? entriesOf(file.entries) : wrong('it is not an export of the storage of a local server')
  )
  return entries ?? { ok: false, error: 'The file does not exist.' }
}

// One character takes at most 6 bytes, for example \u0001 in a key. The rest is
// for the quotes, the spaces and the line of each entry.
const MAX_FILE_BYTES = 6 * STORAGE_CAPACITY + 20 * MAX_STORAGE_KEYS + 1_000

async function readEntries(path: string, check: (file: unknown) => Result<Entries, string>): Promise<Result<Entries, string> | undefined> {
  let content: Result<string, string>
  try {
    content = await readRegularFile(path)
  } catch (error) {
    return isMissingFile(error) ? undefined : { ok: false, error: `The app could not read the file (${codeOf(error)}).` }
  }
  if (!content.ok) return content
  const text = content.value
  // Any program can make a file for an import. The parse of a small file with
  // millions of empty lists takes so much memory that the other servers end.
  if (holdsManyValues(text)) return wrong('it holds too many values')
  try {
    return check(JSON.parse(text))
  } catch {
    return wrong('it is not JSON')
  }
}

/** The size of a pipe or a device says nothing about its content, and the open of a pipe can wait without end. */
async function readRegularFile(path: string): Promise<Result<string, string>> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const stats = await file.stat()
    if (!stats.isFile()) return { ok: false, error: 'The path is not a file.' }
    if (stats.size > MAX_FILE_BYTES) return wrong('it is too large')
    // Reads no more than this size, also when another program makes the file longer now.
    const bytes = Buffer.alloc(stats.size)
    let length = 0
    for (;;) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length)
      if (bytesRead === 0) return { ok: true, value: bytes.toString('utf8', 0, length) }
      length += bytesRead
    }
  } finally {
    await file.close()
  }
}

function entriesOf(value: unknown): Result<Entries, string> {
  if (!isObject(value)) return wrong('it has no entries')
  const entries = new Map<string, string>()
  for (const [key, json] of Object.entries(value)) {
    if (!KeySchema.safeParse(key).success) return wrong(`a key is empty or longer than ${count(MAX_KEY_LENGTH)} characters`)
    if (typeof json !== 'string') return wrong(`the value of "${key}" is not a JSON text`)
    if (json.length > MAX_VALUE_LENGTH) return wrong(`the value of "${key}" is longer than ${count(MAX_VALUE_LENGTH)} characters`)
    entries.set(key, json)
  }
  if (entries.size > MAX_STORAGE_KEYS) return wrong(`it holds more than ${count(MAX_STORAGE_KEYS)} keys`)
  if (lengthOf(entries) > STORAGE_CAPACITY) return wrong(`it holds more than ${count(STORAGE_CAPACITY)} characters`)
  return { ok: true, value: entries }
}

/** Counts the commas and the opening brackets outside of texts. A storage file has one for each entry, and three more. */
function holdsManyValues(json: string): boolean {
  let values = 0
  let inText = false
  for (let i = 0; i < json.length; i++) {
    const char = json[i]
    if (inText) {
      if (char === '\\') i += 1
      else if (char === '"') inText = false
    } else if (char === '"') inText = true
    else if ((char === ',' || char === '[' || char === '{') && ++values > MAX_STORAGE_KEYS + 3) return true
  }
  return false
}

function lengthOf(entries: Entries): number {
  let length = 0
  for (const [key, json] of entries) length += key.length + json.length
  return length
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const wrong = (why: string): Result<never, string> => ({ ok: false, error: `The file has the wrong format: ${why}.` })

/** The message of an error from the system holds the path of the file, so it stays out of what others read. */
export const codeOf = (error: unknown): string => (error instanceof Error && 'code' in error ? String(error.code) : 'unknown error')
