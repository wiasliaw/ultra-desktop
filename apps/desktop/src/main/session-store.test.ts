import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatItem } from '../shared/chat'
import { createSessionStore, localDate, sessionDir, type SessionStore } from './session-store'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, rename: vi.fn(actual.rename) }
})

const { rename: realRename } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')

const FIRST_DAY = new Date(2027, 0, 2, 9, 30)
const NEXT_DAY = new Date(2027, 0, 3, 0, 5)
const user = (text: string): ChatItem => ({ kind: 'user', id: `user-${text}`, text })
const answer = (text: string): ChatItem => ({ kind: 'assistant', id: `assistant-${text}`, text })

let sandbox: string
let outside: string
let userDataDir: string
let clock: Date
let store: SessionStore

// The user data folder sits four levels inside a folder that belongs to this test, with a file beside it. A path
// that climbs out of the sessions folder then lands inside the sandbox, where the test sees the damage. It must
// never reach a folder that the test does not own.
beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'session-store-'))
  outside = join(sandbox, 'one', 'outside.txt')
  userDataDir = join(sandbox, 'one', 'two', 'three', 'user-data')
  await mkdir(userDataDir, { recursive: true })
  await writeFile(outside, 'not a session')
  clock = FIRST_DAY
  store = createSessionStore({ userDataDir, now: () => clock })
})

afterEach(async () => {
  vi.mocked(rename).mockReset()
  await rm(sandbox, { recursive: true, force: true })
})

const sessionsDir = () => join(userDataDir, 'sessions')
const titles = async () => (await store.list()).map((record) => record.title)

function crashOnRename(): void {
  vi.mocked(rename).mockImplementationOnce(async () => {
    throw new Error('simulated crash')
  })
}

describe('create', () => {
  it('makes a folder with the record and the first messages, and read, readMessages and list return them', async () => {
    const record = await store.create([user('Hello')])

    expect(record).toMatchObject({ title: '2027-01-02 #1', date: '2027-01-02', dayNumber: 1, pinned: false, archived: false, unread: false, lastState: 'idle' })
    expect(record.lastActivityAt).toBe(FIRST_DAY.toISOString())
    expect(record.agentSessionId).toBeUndefined()
    expect((await readdir(join(sessionsDir(), record.id))).sort()).toEqual(['messages.json', 'session.json'])
    expect(await store.read(record.id)).toEqual(record)
    expect(await store.readMessages(record.id)).toEqual({ ok: true, items: [user('Hello')] })
    expect(await store.list()).toEqual([record])
  })

  it('numbers the sessions of one day from 1, also when they start at the same time, and starts at 1 on the next day', async () => {
    await store.create([user('a')])
    await Promise.all([store.create([user('b')]), store.create([user('c')]), store.create([user('d')])])
    clock = NEXT_DAY
    await store.create([user('e')])

    expect((await titles()).sort()).toEqual(['2027-01-02 #1', '2027-01-02 #2', '2027-01-02 #3', '2027-01-02 #4', '2027-01-03 #1'])
  })

  it('does not use the number of a deleted session again', async () => {
    await store.create([user('a')])
    const second = await store.create([user('b')])
    await store.remove(second.id)

    expect((await store.create([user('c')])).title).toBe('2027-01-02 #3')
  })

  it('continues after the highest number of the day when the counter does not read', async () => {
    await store.create([user('a')])
    await store.create([user('b')])
    await writeFile(join(sessionsDir(), 'counter.json'), '{ not json')

    expect((await store.create([user('c')])).title).toBe('2027-01-02 #3')
  })

  it('uses the local date', () => {
    expect(localDate(new Date(2027, 0, 2, 23, 59))).toBe('2027-01-02')
    expect(localDate(new Date(2027, 11, 31, 0, 0))).toBe('2027-12-31')
  })
})

describe('list', () => {
  it('puts the newest activity first and leaves out what is not a session', async () => {
    const older = await store.create([user('a')])
    clock = NEXT_DAY
    const newer = await store.create([user('b')])
    await mkdir(join(sessionsDir(), 'not-a-uuid'))
    await mkdir(join(sessionsDir(), '7b1f4a52-5d0c-4a1e-9c3b-2f6f0d1e8a90'))
    const damaged = await store.create([user('c')])
    await writeFile(join(sessionsDir(), damaged.id, 'session.json'), '{ not json')
    const moved = await store.create([user('d')])
    const record = JSON.parse(await readFile(join(sessionsDir(), moved.id, 'session.json'), 'utf8')) as Record<string, unknown>
    await writeFile(join(sessionsDir(), moved.id, 'session.json'), JSON.stringify({ ...record, id: older.id }))

    expect((await store.list()).map((entry) => entry.id)).toEqual([newer.id, older.id])
  })

  it('is empty before the first session', async () => {
    expect(await store.list()).toEqual([])
  })
})

describe('update', () => {
  it('changes the fields of the record and keeps the id, the date and the number', async () => {
    const record = await store.create([user('a')])
    const updated = await store.update(record.id, { title: 'Inventory tool', pinned: true, agentSessionId: 'acp-1', model: 'opus', effort: 'high' })

    expect(updated).toEqual({ ...record, title: 'Inventory tool', pinned: true, agentSessionId: 'acp-1', model: 'opus', effort: 'high' })
    expect(await store.read(record.id)).toEqual(updated)
    const forged = await store.update(record.id, { id: 'other', dayNumber: 9 } as never)
    expect(forged).toMatchObject({ id: record.id, dayNumber: 1 })
  })

  it('writes nothing for a session that does not exist', async () => {
    const record = await store.create([user('a')])
    await store.remove(record.id)

    expect(await store.update(record.id, { title: 'Back' })).toBeUndefined()
    expect(await readdir(sessionsDir())).toEqual(['counter.json'])
  })

  it('keeps the old record when the write fails before the rename', async () => {
    const record = await store.create([user('a')])
    crashOnRename()

    await expect(store.update(record.id, { title: 'Lost' })).rejects.toThrow('simulated crash')
    expect(await store.read(record.id)).toEqual(record)
    expect(await titles()).toEqual(['2027-01-02 #1'])
  })
})

describe('messages', () => {
  it('replaces the messages of a session', async () => {
    const record = await store.create([user('a')])
    await store.writeMessages(record.id, [user('a'), answer('b')])

    expect(await store.readMessages(record.id)).toEqual({ ok: true, items: [user('a'), answer('b')] })
  })

  it('keeps the old messages when the write fails before the rename', async () => {
    const record = await store.create([user('a')])
    crashOnRename()

    await expect(store.writeMessages(record.id, [user('a'), answer('lost')])).rejects.toThrow('simulated crash')
    expect(await store.readMessages(record.id)).toEqual({ ok: true, items: [user('a')] })
  })

  it('does not make the folder of a deleted session again', async () => {
    const record = await store.create([user('a')])
    await store.remove(record.id)

    await expect(store.writeMessages(record.id, [user('late')])).rejects.toThrow()
    expect(await readdir(sessionsDir())).toEqual(['counter.json'])
  })

  it('says when the messages are damaged or gone', async () => {
    const record = await store.create([user('a')])
    await writeFile(join(sessionsDir(), record.id, 'messages.json'), JSON.stringify([{ kind: 'user', id: 'x' }]))
    expect(await store.readMessages(record.id)).toEqual({ ok: false, error: 'damaged' })
    await rm(join(sessionsDir(), record.id, 'messages.json'))
    expect(await store.readMessages(record.id)).toEqual({ ok: false, error: 'not-found' })
  })
})

describe('remove', () => {
  it('deletes the folder of the session and no other one', async () => {
    const kept = await store.create([user('a')])
    const removed = await store.create([user('b')])
    await store.remove(removed.id)

    expect((await readdir(sessionsDir())).sort()).toEqual(['counter.json', kept.id].sort())
    expect(await store.readMessages(kept.id)).toEqual({ ok: true, items: [user('a')] })
    expect(await readFile(outside, 'utf8')).toBe('not a session')
  })

  it('waits for a write of the same session that runs', async () => {
    const record = await store.create([user('a')])
    let release: (() => void) | undefined
    vi.mocked(rename).mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => (release = resolve))
      return realRename(...args)
    })
    const write = store.writeMessages(record.id, [user('a'), answer('b')])
    const removed = store.remove(record.id)
    await vi.waitFor(() => expect(release).toBeDefined())
    expect(await readdir(join(sessionsDir(), record.id))).toContain('messages.json.tmp')
    release!()
    await Promise.all([write, removed])

    expect(await readdir(sessionsDir())).toEqual(['counter.json'])
  })
})

describe('search', () => {
  beforeEach(async () => {
    const a = await store.create([user('How do I set the alert threshold?'), answer('Set the threshold in the settings.')])
    await store.update(a.id, { title: 'Alerts' })
    const b = await store.create([user('Plan the "inventory" tool'), answer('Use C:\\data for the files.')])
    await store.update(b.id, { title: 'Inventory tool', archived: true })
    await store.create([user('Nothing here'), { kind: 'tool', id: 'call-1', serverName: 'Notes', tool: 'create_note', args: { title: 'zebra' }, status: 'succeeded' }])
  })

  const found = async (query: string) => (await store.search(query)).map((hit) => ({ title: hit.record.title, snippet: hit.snippet }))

  it('finds a word of a message without regard to case, and gives a part of that message', async () => {
    expect(await found('THRESHOLD')).toEqual([{ title: 'Alerts', snippet: 'How do I set the alert threshold?' }])
  })

  it('finds a part of a title, also of an archived session', async () => {
    expect(await found('invent')).toEqual([{ title: 'Inventory tool', snippet: 'Plan the "inventory" tool' }])
    expect(await found('alerts')).toEqual([{ title: 'Alerts', snippet: undefined }])
  })

  it('finds text with quotes and backslashes as the user typed it', async () => {
    expect(await found('"inventory"')).toEqual([{ title: 'Inventory tool', snippet: 'Plan the "inventory" tool' }])
    expect(await found('c:\\data')).toEqual([{ title: 'Inventory tool', snippet: 'Use C:\\data for the files.' }])
  })

  it('finds nothing for a text that no session holds, for a key of the file, for a tool argument and for an empty text', async () => {
    expect(await found('zqxjvwk')).toEqual([])
    expect(await found('assistant')).toEqual([])
    expect(await found('zebra')).toEqual([])
    expect(await found('  ')).toEqual([])
  })

  it('cuts a long message around the match', async () => {
    const long = `${'a'.repeat(100)} threshold ${'b'.repeat(200)}`
    await store.create([answer(long)])
    const snippets = (await store.search('threshold')).map((hit) => hit.snippet)
    expect(snippets).toContain(`…${'a'.repeat(39)} threshold ${'b'.repeat(79)}…`)
  })

  it('skips damaged messages and still matches the title', async () => {
    const [alerts] = (await store.list()).filter((record) => record.title === 'Alerts')
    await writeFile(join(sessionsDir(), alerts!.id, 'messages.json'), '[{ "kind": "user", "text": "threshold" ')
    expect(await found('threshold')).toEqual([])
    expect(await found('alert')).toEqual([{ title: 'Alerts', snippet: undefined }])
  })
})

// The path check only names paths. It touches no file, so a test can break it without harm.
describe('the folder of a session', () => {
  it('is a direct child of the sessions folder, and only for a UUID', () => {
    const root = join('/', 'one', 'two', 'three', 'user-data')
    const id = '7b1f4a52-5d0c-4a1e-9c3b-2f6f0d1e8a90'
    expect(sessionDir(root, id)).toBe(join(root, 'sessions', id))
    for (const name of ['', '.', '..', '../..', '../sessions', 'counter.json', 'a/b', '/etc', `${id}/..`, `${id}/../..`, `../${id}`, `${id} `, id.toUpperCase().replace(/-/g, '')]) {
      expect(sessionDir(root, name), name).toBeUndefined()
    }
  })
})

describe('ids that are not session ids', () => {
  const bad = ['..', '../..', '../../..', '.', '', 'counter.json', 'a/b', '/etc', '7b1f4a52-5d0c-4a1e-9c3b-2f6f0d1e8a90/..']

  it('read, update and remove touch nothing, and a write is refused', async () => {
    const record = await store.create([user('a')])
    const before = await readdir(sandbox, { recursive: true })
    for (const id of bad) {
      expect(await store.read(id), id).toBeUndefined()
      expect(await store.readMessages(id), id).toEqual({ ok: false, error: 'not-found' })
      expect(await store.update(id, { title: 'x' }), id).toBeUndefined()
      await expect(store.writeMessages(id, [user('x')]), id).rejects.toThrow('not a session id')
      await store.remove(id)
    }
    expect(await readdir(sandbox, { recursive: true })).toEqual(before)
    expect(await readFile(outside, 'utf8')).toBe('not a session')
    expect(await store.read(record.id)).toEqual(record)
  })
})
