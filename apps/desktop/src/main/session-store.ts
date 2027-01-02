import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { ChatItem } from '../shared/chat'
import { directChild, isMissingFile, readTextFile, replaceFile } from './files'
import { createTurns } from './turns'

const SessionRecordSchema = z.object({
  id: z.uuid().brand<'SessionId'>(),
  /** The id of the session at the agent. It exists once the agent started, before the first prompt. */
  agentSessionId: z.string().min(1).optional(),
  title: z.string().min(1),
  /** The local date of the first message, and its number on that day. */
  date: z.iso.date(),
  dayNumber: z.number().int().positive(),
  pinned: z.boolean(),
  archived: z.boolean(),
  model: z.string().min(1).optional(),
  effort: z.string().min(1).optional(),
  lastActivityAt: z.iso.datetime({ offset: true }),
  unread: z.boolean(),
  lastState: z.enum(['idle', 'failed']),
  usage: z.object({ used: z.number().int().nonnegative(), size: z.number().int().positive() }).optional()
})

export type SessionRecord = z.infer<typeof SessionRecordSchema>
export type SessionId = SessionRecord['id']
/** The fields that change after the start of a session. */
export type SessionChange = Partial<Omit<SessionRecord, 'id' | 'date' | 'dayNumber'>>

const ToolStatusSchema = z.enum(['awaiting-approval', 'running', 'succeeded', 'failed', 'denied'])
const ChatItemSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user'), id: z.string(), text: z.string() }),
  z.object({ kind: z.literal('assistant'), id: z.string(), text: z.string() }),
  z.object({
    kind: z.literal('tool'),
    id: z.string(),
    serverName: z.string(),
    tool: z.string(),
    args: z.record(z.string(), z.unknown()),
    status: ToolStatusSchema,
    message: z.string().optional()
  }),
  z.object({ kind: z.literal('artifact'), id: z.string(), artifactId: z.string(), title: z.string(), action: z.enum(['created', 'updated']) }),
  z.object({ kind: z.literal('error'), id: z.string(), message: z.string() })
]) satisfies z.ZodType<ChatItem>
const MessagesSchema = z.array(ChatItemSchema)

const CounterSchema = z.object({ date: z.iso.date(), last: z.number().int().nonnegative() })

export type Messages = { readonly ok: true; readonly items: ChatItem[] } | { readonly ok: false; readonly error: 'not-found' | 'damaged' }

export interface SessionSearchHit {
  readonly record: SessionRecord
  readonly snippet?: string
}

export interface SessionStore {
  /** Makes the folder of a new session with its first messages. The title is the local date and the next number of that day. */
  create(items: readonly ChatItem[]): Promise<SessionRecord>
  /** Every session whose record reads, newest activity first. */
  list(): Promise<SessionRecord[]>
  read(id: string): Promise<SessionRecord | undefined>
  readMessages(id: string): Promise<Messages>
  /** Changes the record of a session. Resolves to undefined when the session does not exist. */
  update(id: string, change: SessionChange): Promise<SessionRecord | undefined>
  /** Replaces the messages of a session that exists. */
  writeMessages(id: string, items: readonly ChatItem[]): Promise<void>
  remove(id: string): Promise<void>
  /** The sessions whose title or user and agent messages hold `query`, without regard to case. */
  search(query: string): Promise<SessionSearchHit[]>
}

const SESSIONS_DIR = 'sessions'
const COUNTER_FILE = 'counter.json'
const SESSION_FILE = 'session.json'
const MESSAGES_FILE = 'messages.json'
const SEARCH_READS = 4
const SNIPPET_BEFORE = 40
const SNIPPET_AFTER = 80

// An id names a folder, so anything that is not a UUID never reaches the file system.
function isSessionId(id: string): boolean {
  return z.uuid().safeParse(id).success
}

/**
 * The folder of one session, or undefined when the id cannot name one. Two checks that do not depend on each other:
 * the id is a UUID, and the folder is a direct child of the sessions folder. Every path that holds an id comes from
 * here, so a mistake in one check cannot send a read, a write or a delete to another place on the disk.
 */
export function sessionDir(userDataDir: string, id: string): string | undefined {
  return isSessionId(id) ? directChild(join(userDataDir, SESSIONS_DIR), id) : undefined
}

export function localDate(time: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())}`
}

export function createSessionStore(options: { readonly userDataDir: string; readonly now?: () => Date }): SessionStore {
  const { userDataDir, now = () => new Date() } = options
  const root = join(userDataDir, SESSIONS_DIR)
  // The writes of one session run one after the other, and so do the takes of a number. The temporary file of a
  // write has a fixed name, and a delete must not race a write into the folder that it removes.
  const inTurn = createTurns()

  async function read(id: string): Promise<SessionRecord | undefined> {
    const dir = sessionDir(userDataDir, id)
    const text = dir === undefined ? undefined : await readTextFile(join(dir, SESSION_FILE))
    if (text === undefined) return undefined
    const parsed = SessionRecordSchema.safeParse(parseJson(text))
    return parsed.success && parsed.data.id === id ? parsed.data : undefined
  }

  async function sessionIds(): Promise<string[]> {
    const entries = await readdir(root, { withFileTypes: true }).catch((error: unknown) => {
      if (isMissingFile(error)) return []
      throw error
    })
    return entries.filter((entry) => entry.isDirectory() && isSessionId(entry.name)).map((entry) => entry.name)
  }

  async function list(): Promise<SessionRecord[]> {
    const records = await Promise.all((await sessionIds()).map(read))
    return records.filter((record) => record !== undefined).sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt))
  }

  // A number never returns on one day: the counter remembers the last number, also of a session that the user deleted.
  // Without a counter that reads, the numbers of the sessions that exist are the only record left.
  async function takeNumber(date: string): Promise<number> {
    const path = join(root, COUNTER_FILE)
    const stored = CounterSchema.safeParse(parseJson((await readTextFile(path)) ?? ''))
    const last = stored.success
      ? stored.data.date === date
        ? stored.data.last
        : 0
      : Math.max(0, ...(await list()).filter((record) => record.date === date).map((record) => record.dayNumber))
    await mkdir(root, { recursive: true })
    await replaceFile(path, `${JSON.stringify({ date, last: last + 1 })}\n`)
    return last + 1
  }

  async function search(query: string): Promise<SessionSearchHit[]> {
    if (query.trim() === '') return []
    const inText = new RegExp(escapeRegExp(query), 'iu')
    // The file holds each message as a JSON string, so the raw test looks for the query in that form. It can also
    // hit a key or a tool argument; the parse below removes those.
    const inFile = new RegExp(escapeRegExp(JSON.stringify(query).slice(1, -1)), 'iu')
    const hits = await mapWithLimit(await sessionIds(), SEARCH_READS, async (id): Promise<SessionSearchHit | undefined> => {
      const record = await read(id)
      const dir = sessionDir(userDataDir, id)
      if (!record || dir === undefined) return undefined
      const inTitle = inText.test(record.title)
      const text = await readTextFile(join(dir, MESSAGES_FILE))
      if (text === undefined || !inFile.test(text)) return inTitle ? { record } : undefined
      const parsed = MessagesSchema.safeParse(parseJson(text))
      const snippet = parsed.success ? firstSnippet(parsed.data, inText) : undefined
      return snippet !== undefined ? { record, snippet } : inTitle ? { record } : undefined
    })
    return hits.filter((hit) => hit !== undefined).sort((a, b) => b.record.lastActivityAt.localeCompare(a.record.lastActivityAt))
  }

  return {
    async create(items) {
      const time = now()
      const date = localDate(time)
      const dayNumber = await inTurn(COUNTER_FILE, () => takeNumber(date))
      const id = randomUUID()
      const record = SessionRecordSchema.parse({
        id,
        title: `${date} #${dayNumber}`,
        date,
        dayNumber,
        pinned: false,
        archived: false,
        lastActivityAt: time.toISOString(),
        unread: false,
        lastState: 'idle'
      } satisfies z.input<typeof SessionRecordSchema>)
      const dir = sessionDir(userDataDir, record.id)
      if (dir === undefined) throw new Error(`"${record.id}" is not a session id`)
      await mkdir(dir, { recursive: true })
      // The record comes last: a folder without a record is not a session, so a crash in between lists nothing.
      await replaceFile(join(dir, MESSAGES_FILE), JSON.stringify(items))
      await replaceFile(join(dir, SESSION_FILE), formatRecord(record))
      return record
    },

    list,
    read,

    async readMessages(id) {
      const dir = sessionDir(userDataDir, id)
      const text = dir === undefined ? undefined : await readTextFile(join(dir, MESSAGES_FILE))
      if (text === undefined) return { ok: false, error: 'not-found' }
      const parsed = MessagesSchema.safeParse(parseJson(text))
      return parsed.success ? { ok: true, items: parsed.data } : { ok: false, error: 'damaged' }
    },

    update(id, change) {
      return inTurn(id, async () => {
        const current = await read(id)
        const dir = sessionDir(userDataDir, id)
        if (!current || dir === undefined) return undefined
        const next = SessionRecordSchema.parse({ ...current, ...change, id: current.id, date: current.date, dayNumber: current.dayNumber })
        await replaceFile(join(dir, SESSION_FILE), formatRecord(next))
        return next
      })
    },

    writeMessages(id, items) {
      return inTurn(id, async () => {
        const dir = sessionDir(userDataDir, id)
        if (dir === undefined) throw new Error(`"${id}" is not a session id`)
        // The folder is not made again: a write that comes after a delete fails.
        await replaceFile(join(dir, MESSAGES_FILE), JSON.stringify(items))
      })
    },

    remove(id) {
      return inTurn(id, async () => {
        const dir = sessionDir(userDataDir, id)
        if (dir !== undefined) await rm(dir, { recursive: true, force: true })
      })
    },

    search
  }
}

function formatRecord(record: SessionRecord): string {
  return `${JSON.stringify(record, null, 2)}\n`
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function firstSnippet(items: readonly ChatItem[], pattern: RegExp): string | undefined {
  for (const item of items) {
    if (item.kind !== 'user' && item.kind !== 'assistant') continue
    const match = pattern.exec(item.text)
    if (!match) continue
    const start = Math.max(0, match.index - SNIPPET_BEFORE)
    const end = Math.min(item.text.length, match.index + match[0].length + SNIPPET_AFTER)
    const part = item.text.slice(start, end).replace(/\s+/g, ' ').trim()
    return `${start > 0 ? '…' : ''}${part}${end < item.text.length ? '…' : ''}`
  }
  return undefined
}

async function mapWithLimit<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await work(items[index]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}
