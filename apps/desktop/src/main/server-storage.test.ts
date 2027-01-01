import { execFileSync } from 'node:child_process'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_CHANGES_IN_ONE_STEP, MAX_KEY_LENGTH, MAX_STORAGE_KEYS, MAX_VALUE_LENGTH, STORAGE_CAPACITY } from './server-limits'
import { openStorage, readExport, readStorage, writeExport, writeStorage, type Entries, type ServerStorage, type StorageChange } from './server-storage'
import { createOwnedFolder } from './testing/owned-folder'

let folder: Awaited<ReturnType<typeof createOwnedFolder>>
let file: string
const warn = vi.fn()

beforeEach(async () => {
  folder = await createOwnedFolder()
  file = join(folder.path, 'storage.json')
  await writeFile(file, '{}\n')
})

afterEach(() => folder.remove())

async function open(): Promise<ServerStorage> {
  const storage = await openStorage(file, { warn })
  if (!storage.ok) throw new Error(storage.error)
  return storage.value
}

const set = (request: number, key: string, json: string): StorageChange => ({ request, op: 'set', key, json })
const remove = (request: number, key: string): StorageChange => ({ request, op: 'delete', key })
const stored = async () => JSON.parse(await readFile(file, 'utf8')) as unknown

describe('openStorage', () => {
  it('has each change on the disk before it answers, and a new start reads it', async () => {
    const storage = await open()

    expect(await storage.change([set(1, 'notes', '[1,2]'), set(2, 'old', '1'), remove(3, 'old'), remove(4, 'never there')])).toEqual([1, 2, 3, 4].map((request) => ({ request, ok: true })))
    expect(await stored()).toEqual({ notes: '[1,2]' })
    expect(await storage.change([set(5, 'title', '"a"')])).toEqual([{ request: 5, ok: true }])

    expect(JSON.parse(await (await open()).json())).toEqual({ notes: '[1,2]', title: '"a"' })
  })

  it('keeps each key and each text as it is, and does not parse a value', async () => {
    const entries = { __proto_: '1', 'a"b\\c\n\u2028\u0000': '"\\u0000"', 筆記: '"字\ud83d\ude00"', '7': '7', 'not json': '{[', constructor: 'null' }
    const storage = await open()

    await storage.change([...Object.entries(entries), ['__proto__', '"own"'] as const].map(([key, json], index) => set(index, key, json)))

    const text = await (await open()).json()
    expect(new Map(Object.entries(JSON.parse(text) as Record<string, string>))).toEqual(new Map([...Object.entries(entries), ['__proto__', '"own"']]))
  })

  it('refuses a change that goes past the capacity, and takes the others', async () => {
    const storage = await open()
    const value = 'x'.repeat(MAX_VALUE_LENGTH)
    const full = { ok: false, message: expect.stringMatching(/^The storage is full\. It holds at most 10,000 keys and 5,000,000 characters/) as unknown }
    const keys = Array.from({ length: STORAGE_CAPACITY / MAX_VALUE_LENGTH }, (_, i) => String(i))

    // The keys count too, so the last value does not fit.
    for (const key of keys.slice(0, -1)) expect(await storage.change([set(1, key, value)])).toMatchObject([{ ok: true }])
    expect(await storage.change([set(1, keys.at(-1)!, value)])).toMatchObject([full])
    expect(await storage.change([set(1, 'small', '1'), remove(2, '0'), set(3, '4', value), set(4, '5', value)])).toMatchObject([{ ok: true }, { ok: true }, { ok: true }, full])
    // A smaller value in the place of a larger one gives room again.
    expect(await storage.change([set(1, '4', '1'), set(2, '5', value)])).toMatchObject([{ ok: true }, { ok: true }])
    expect(Object.keys((await stored()) as object).sort()).toEqual(['1', '2', '3', '4', '5', 'small'])
  })

  it('refuses one key too many', async () => {
    const storage = await open()
    const changes = Array.from({ length: MAX_STORAGE_KEYS }, (_, i) => set(i, `key ${i}`, '1'))

    for (let i = 0; i < changes.length; i += MAX_CHANGES_IN_ONE_STEP) {
      expect((await storage.change(changes.slice(i, i + MAX_CHANGES_IN_ONE_STEP))).every(({ ok }) => ok)).toBe(true)
    }
    expect(await storage.change([set(1, 'one more', '1'), set(2, 'key 1', '2')])).toMatchObject([{ ok: false }, { ok: true }])
  })

  // The page of the app sends none of these. A program that took over its page can.
  it.each<[string, unknown]>([
    ['no list', { request: 1, op: 'set', key: 'a', json: '1' }],
    ['an empty list', []],
    ['a list with a hole', [set(1, 'a', '1'), null]],
    ['a read', [{ request: 1, op: 'list' }]],
    ['a request without a number', [{ ...set(1, 'a', '1'), request: '1' }]],
    ['a value that is not a text', [{ ...set(1, 'a', '1'), json: [1] }]],
    ['no value', [{ request: 1, op: 'set', key: 'a' }]],
    ['an empty key', [set(1, '', '1')]],
    ['a long key', [remove(1, 'k'.repeat(MAX_KEY_LENGTH + 1))]],
    ['a long value', [set(1, 'a', 'x'.repeat(MAX_VALUE_LENGTH + 1))]],
    ['too many changes', Array.from({ length: MAX_CHANGES_IN_ONE_STEP + 1 }, (_, i) => set(i, 'a', '1'))],
    // Each change is small enough, and the storage would hold the last one. The keys count too.
    ['too many characters', Array.from({ length: 5 }, (_, i) => set(i, 'a', 'x'.repeat(MAX_VALUE_LENGTH)))]
  ])('refuses a step with %s, and changes nothing', async (_, step) => {
    const storage = await open()
    await storage.change([set(1, 'a', '"old"')])

    await expect(storage.change(step)).rejects.toThrow()

    expect(await stored()).toEqual({ a: '"old"' })
    expect(await storage.change([set(2, 'b', '1')])).toEqual([{ request: 2, ok: true }])
    expect(await stored()).toEqual({ a: '"old"', b: '1' })
  })

  it('fails each change of a write that fails, and keeps the old data', async () => {
    const storage = await open()
    await storage.change([set(1, 'a', '1')])
    // No file can get this name now.
    await mkdir(`${file}.tmp`)

    expect(await storage.change([set(2, 'a', '2'), remove(3, 'a')])).toEqual(
      // The path of the file holds the name of the user, so the program does not get it.
      [2, 3].map((request) => ({ request, ok: false, message: 'The app could not write the storage (EISDIR).' }))
    )
    expect(warn).toHaveBeenLastCalledWith(expect.stringContaining(`${file}.tmp`))
    expect(await stored()).toEqual({ a: '1' })
  })

  it('says why it cannot open a file', async () => {
    await writeFile(file, '{ not json')
    expect(await openStorage(file, { warn })).toEqual({ ok: false, error: 'The file has the wrong format: it is not JSON.' })
    expect(await openStorage(join(folder.path, 'gone.json'), { warn })).toEqual({ ok: false, error: 'The storage file is missing.' })
  })
})

describe('an export', () => {
  const entries: Entries = new Map([
    ['notes', '[{"title":"a"}]'],
    ['__proto__', '1']
  ])

  it('is one JSON file with a format mark, and comes back the same', async () => {
    const path = join(folder.path, 'export.json')
    await writeFile(path, 'an older file')

    expect(await writeExport(path, entries)).toEqual({ ok: true, value: undefined })

    expect(await readFile(path, 'utf8')).toBe(
      ['{', '  "format": "ultra-desktop-local-server-storage-1",', '  "entries": {', '    "notes": "[{\\"title\\":\\"a\\"}]",', '    "__proto__": "1"', '  }', '}', ''].join('\n')
    )
    expect(await readExport(path)).toEqual({ ok: true, value: entries })
    expect((await readdir(folder.path)).sort()).toEqual(['export.json', 'storage.json'])
  })

  it('of the largest storage comes back the same, also when each character takes the most room', async () => {
    const path = join(folder.path, 'export.json')
    const keyOf = (i: number) => `${String(i).padStart(5, '0')}${'\u0001'.repeat(MAX_KEY_LENGTH - 5)}`
    const largest = new Map(Array.from({ length: MAX_STORAGE_KEYS }, (_, i) => [keyOf(i), '字'.repeat(STORAGE_CAPACITY / MAX_STORAGE_KEYS - MAX_KEY_LENGTH)]))

    expect(await writeExport(path, largest)).toMatchObject({ ok: true })
    const read = await readExport(path)
    expect(read.ok && read.value.size).toBe(MAX_STORAGE_KEYS)
    expect(read.ok && read.value.get(keyOf(7))).toBe(largest.get(keyOf(7)))

    await writeStorage(file, largest)
    expect((await readStorage(file))?.ok).toBe(true)
  })

  it('leaves no file behind when the app cannot write it', async () => {
    expect(await writeExport(join(folder.path, 'gone', 'export.json'), entries)).toEqual({ ok: false, error: 'The app could not write the file (ENOENT).' })
    await mkdir(join(folder.path, 'taken'))
    expect(await writeExport(join(folder.path, 'taken'), entries)).toMatchObject({ ok: false })
    expect((await readdir(folder.path)).sort()).toEqual(['storage.json', 'taken'])
  })
})

describe('readExport', () => {
  const format = 'ultra-desktop-local-server-storage-1'

  it.each<[string, string, string]>([
    ['text that is not JSON', 'hello', 'it is not JSON'],
    ['the storage file itself', '{"notes":"[]"}', 'it is not an export'],
    ['another format', JSON.stringify({ format: 'other', entries: {} }), 'it is not an export'],
    ['a list', '[]', 'it is not an export'],
    ['null', 'null', 'it is not an export'],
    ['no entries', JSON.stringify({ format }), 'it has no entries'],
    ['a list of entries', JSON.stringify({ format, entries: ['a'] }), 'it has no entries'],
    ['a value that is not a text', JSON.stringify({ format, entries: { notes: [1] } }), 'the value of "notes" is not a JSON text'],
    ['an empty key', JSON.stringify({ format, entries: { '': '1' } }), 'a key is empty or longer than 200 characters'],
    ['a long key', JSON.stringify({ format, entries: { ['k'.repeat(MAX_KEY_LENGTH + 1)]: '1' } }), 'a key is empty or longer than 200 characters'],
    ['a long value', JSON.stringify({ format, entries: { a: 'x'.repeat(MAX_VALUE_LENGTH + 1) } }), 'the value of "a" is longer than 1,000,000 characters'],
    [
      'more characters than the capacity',
      JSON.stringify({ format, entries: Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((key) => [key, 'x'.repeat(MAX_VALUE_LENGTH)])) }),
      'it holds more than 5,000,000 characters'
    ],
    ['more keys than the limit', JSON.stringify({ format, entries: Object.fromEntries(Array.from({ length: MAX_STORAGE_KEYS + 1 }, (_, i) => [`k${i}`, '1'])) }), 'it holds more than 10,000 keys'],
    ['a small text with millions of values', `{"format":"${format}","entries":{"a":[${'[],'.repeat(3_000_000)}[]]}}`, 'it holds too many values'],
    ['a file that no export can reach', ' '.repeat(31_000_000), 'it is too large']
  ])('refuses %s', async (_, content, why) => {
    await writeFile(file, content)
    expect(await readExport(file)).toEqual({ ok: false, error: expect.stringContaining(`The file has the wrong format: ${why}`) as unknown })
  })

  it('does not count commas and brackets inside of a value', async () => {
    const entries = new Map([['a', JSON.stringify(Array.from({ length: 50_000 }, () => ['"\\,[{']))]])
    await writeExport(file, entries)
    expect(await readExport(file)).toEqual({ ok: true, value: entries })
  })

  it('refuses a path that is not a file, also a pipe that nobody writes to', async () => {
    const pipe = join(folder.path, 'pipe')
    execFileSync('mkfifo', [pipe])

    for (const path of [pipe, folder.path, '/dev/zero']) expect(await readExport(path), path).toEqual({ ok: false, error: 'The path is not a file.' })
  })

  it('says that a file does not exist', async () => {
    expect(await readExport(join(folder.path, 'gone.json'))).toEqual({ ok: false, error: 'The file does not exist.' })
  })
})
