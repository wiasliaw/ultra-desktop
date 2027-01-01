import type { ConnectorStatus, McpGateway } from '@ultra-desktop/mcp-gateway'
import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LocalServerEvent } from '../shared/local-servers'
import { MAX_ARGUMENTS_LENGTH, MAX_OPEN_ARGUMENTS_LENGTH, MAX_OPEN_CALLS } from './server-limits'
import { createServerService, type ServerService } from './server-service'
import { createFakeServerRuntime, type FakeServerRuntime } from './testing/fake-server-runtime'
import { createOwnedFolder } from './testing/owned-folder'

const URL_A = 'http://127.0.0.1:1111/mcp'
const URL_B = 'http://127.0.0.1:2222/mcp'
const tool = (name: string) => ({ name, description: 'Does it.', inputSchema: { type: 'object' }, readOnly: false })
const definition = { name: 'Counter', description: 'Counts things.', tools: [tool('add')], code: '// 1' }

let folder: Awaited<ReturnType<typeof createOwnedFolder>>
let connectors: ConnectorStatus[]
let listFails: boolean
let connectorsChanged: () => void
let runtime: FakeServerRuntime
let events: LocalServerEvent[]
let service: ServerService

const gateway = {
  list: async () => {
    if (listFails) throw new Error('the connector list could not be loaded')
    return connectors
  },
  listTools: async () => ({ ok: true, value: [{ name: 'list_notes', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] }),
  onChange: (listener: () => void) => {
    connectorsChanged = listener
    return () => undefined
  }
} as unknown as McpGateway

/** The app starts, with the files that it left. */
function startApp(): void {
  runtime = createFakeServerRuntime()
  events = []
  service = createServerService({ store: { userDataDir: folder.path }, gateway, runtime, emit: (event) => events.push(event), log: { warn: () => undefined } })
}

beforeEach(async () => {
  folder = await createOwnedFolder()
  connectors = [{ id: 'notes', name: 'Notes', url: URL_A, state: 'connected' }]
  listFails = false
  startApp()
})

afterEach(() => folder.remove())

const file = (id: string, name: string) => join(folder.path, 'servers', id, name)
const storageOf = async (id: string) => JSON.parse(await readFile(file(id, 'storage.json'), 'utf8')) as unknown

async function agent(name: string, args: Record<string, unknown>): Promise<{ id: string; result: string; state: string; reason?: string; note: string }> {
  const { isError, content } = await service.hostTools.find((candidate) => candidate.name === name)!.handler(args)
  const { text } = content[0] as { text: string }
  if (isError) throw new Error(text)
  return JSON.parse(text) as { id: string; result: string; state: string; note: string }
}
const create = async (changes: Record<string, unknown> = {}) => (await agent('server_create', { ...definition, ...changes })).id
const update = (id: string, changes: Record<string, unknown>) => agent('server_update', { id, ...changes })

async function read(id: string) {
  const server = await service.read(id)
  if (!server.ok) throw new Error(server.error.kind)
  return server.value
}
async function approve(id: string) {
  const approved = await service.approve(id, { version: (await read(id)).version, upstreamUrls: { notes: connectors[0]!.url } })
  if (!approved.ok) throw new Error(approved.error.kind)
  return approved.value
}
async function createApproved(changes: Record<string, unknown> = {}): Promise<string> {
  const id = await create(changes)
  await approve(id)
  return id
}
const call = async (id: string, name = 'add', args: Record<string, unknown> = {}) => service.callTool(id, { tool: name, args: JSON.stringify(args), version: (await read(id)).version })
/** A `set` of the program that runs now. */
const set = (id: string, key: string, json: string) => runtime.programs.get(id)!.storage.change([{ request: 1, op: 'set', key, json }])

describe('a server without an approval', () => {
  it('never starts, whatever the app does with it', async () => {
    const id = await create()
    await writeFile(join(folder.path, 'import.json'), '{"format":"ultra-desktop-local-server-storage-1","entries":{}}')

    await service.startAll()
    await read(id)
    expect(await call(id)).toEqual({ ok: false, message: 'The user did not approve this server yet.' })
    expect(await update(id, { code: '// 2' })).toMatchObject({ state: 'needs-approval' })
    expect(await service.importData(id, join(folder.path, 'import.json'))).toMatchObject({ ok: true, value: { state: 'needs-approval' } })
    expect(await service.restoreData(id)).toMatchObject({ ok: true, value: { state: 'needs-approval' } })
    connectorsChanged()
    await read(id)
    expect(await service.approve(id, { version: '0'.repeat(64), upstreamUrls: {} })).toMatchObject({ ok: false })

    expect(runtime.log).toEqual([])
  })

  it('starts with exactly the approved content', async () => {
    const id = await create()

    expect(await approve(id)).toMatchObject({ state: 'running' })

    expect(runtime.log).toEqual(['start counter'])
    expect(runtime.programs.get(id)).toMatchObject({ code: '// 1', tools: [tool('add')] })
  })
})

describe('the start of the app', () => {
  it('starts each approved server, and a server that fails or is damaged does not stop the others', async () => {
    for (const name of ['First', 'Second', 'Damaged']) await createApproved({ name })
    await create({ name: 'Waiting' })
    await writeFile(file('damaged', 'manifest.json'), '{')
    await writeFile(file('first', 'storage.json'), '{')

    startApp()
    await service.startAll()

    expect(runtime.log).toEqual(['start second'])
    expect(await read('first')).toMatchObject({
      state: 'error',
      reason: 'The app cannot read the data of the server. The file has the wrong format: it is not JSON. Import or restore its data.'
    })
    expect(events.map(({ id, state }) => `${id} ${state}`).sort()).toEqual(['first error', 'second running', 'waiting needs-approval'])
  })

  it('lets a reader wait for the start of the server', async () => {
    const id = await createApproved()
    startApp()

    const started = service.startAll()
    expect(await read(id)).toMatchObject({ state: 'running' })
    await started
    expect(runtime.log).toEqual(['start counter'])
  })
})

describe('the state of a server', () => {
  const broken = { state: 'error', cause: 'program', reason: 'Uncaught Error: broken (line 1)' } as const

  it('is error with the reason after a failed start, and nothing tries again until the server changes', async () => {
    const id = await create()
    runtime.startsWith = broken

    expect(await approve(id)).toMatchObject(broken)
    await service.startAll()
    expect(await read(id)).toMatchObject(broken)
    expect(await call(id)).toEqual({ ok: false, message: `The server did not start. ${broken.reason}` })
    expect(runtime.log).toEqual(['start counter'])

    runtime.startsWith = { state: 'running' }
    expect(await update(id, { code: '// 2' })).toMatchObject({ result: 'updated', state: 'running' })
    expect(runtime.log).toEqual(['start counter', 'stop counter', 'start counter'])
  })

  it('reaches the agent with the reason when its update does not start', async () => {
    const id = await createApproved()
    runtime.startsWith = broken

    expect(await update(id, { code: '// 2' })).toMatchObject({ result: 'updated', state: 'error', reason: broken.reason, note: expect.stringContaining('Correct it with server_update.') as unknown })
  })

  it('is stopped with the reason when the app ended the program, and a call still goes to it', async () => {
    const id = await createApproved()
    const { onStatus } = runtime.programs.get(id)!
    onStatus({ state: 'stopped', reason: 'Too slow.' })

    expect(await read(id)).toMatchObject({ state: 'stopped', reason: 'Too slow.' })
    expect(await call(id)).toEqual({ ok: true, json: '"called"' })
    expect(runtime.log).toEqual(['start counter', 'call counter add {}'])
  })

  it('goes to the window once for each change, with the version', async () => {
    const id = await create()
    const { version } = await approve(id)
    await read(id)
    const { onStatus } = runtime.programs.get(id)!
    onStatus({ state: 'stopped', reason: 'Too slow.' })
    onStatus({ state: 'running' })
    await update(id, { code: '// 2' })
    const second = await read(id)
    // A program that already ended says nothing about the server.
    onStatus({ state: 'stopped', reason: 'Late.' })
    await update(id, { tools: [tool('add'), tool('reset')] })
    const third = await read(id)
    await service.remove(id)

    expect(events).toEqual([
      { id, version, state: 'needs-approval' },
      { id, version, state: 'running' },
      { id, version, state: 'stopped', reason: 'Too slow.' },
      { id, version, state: 'running' },
      { id, version: second.version, state: 'running' },
      { id, version: third.version, state: 'needs-approval' },
      { id, state: 'removed' }
    ])
  })

  it('follows a connector that moves to another server and back', async () => {
    const id = await createApproved({ upstream: [{ connector: 'notes', tool: 'list_notes' }] })
    const other = await createApproved({ name: 'Other' })

    connectors = [{ ...connectors[0]!, url: URL_B }]
    connectorsChanged()
    await vi.waitFor(() => expect(runtime.log.at(-1)).toBe(`stop ${id}`))
    expect(await call(id)).toEqual({ ok: false, message: 'The user did not approve this server yet.' })

    connectors = [{ ...connectors[0]!, url: URL_A }]
    connectorsChanged()
    await vi.waitFor(() => expect(runtime.log.at(-1)).toBe(`start ${id}`))
    expect(runtime.log.filter((line) => line.endsWith(other))).toEqual([`start ${other}`])
  })
})

describe('a connector list that the app cannot read', () => {
  it('holds only the servers that use a connector', async () => {
    const id = await createApproved({ name: 'Alone' })
    const uses = await createApproved({ name: 'Uses', upstream: [{ connector: 'notes', tool: 'list_notes' }] })
    const versions = { [id]: (await read(id)).version, [uses]: (await read(uses)).version }
    startApp()
    listFails = true

    await service.startAll()

    expect(runtime.log).toEqual([`start ${id}`])
    expect(await service.callTool(id, { tool: 'add', args: '{}', version: versions[id]! })).toEqual({ ok: true, json: '"called"' })
    expect(await service.callTool(uses, { tool: 'add', args: '{}', version: versions[uses]! })).toEqual({
      ok: false,
      message: 'The app cannot check this server now, for example because it cannot read the list of connectors. Try again later.'
    })

    listFails = false
    expect(await service.callTool(uses, { tool: 'add', args: '{}', version: versions[uses]! })).toEqual({ ok: true, json: '"called"' })
  })
})

describe('callTool', () => {
  it('gives the arguments as JSON to the program, and its JSON to the caller', async () => {
    const id = await createApproved()
    expect(await call(id, 'add', { by: 2, note: '字' })).toEqual({ ok: true, json: '"called"' })
    expect(runtime.log.at(-1)).toBe('call counter add {"by":2,"note":"字"}')
  })

  it('refuses a call before it reaches the program', async () => {
    const id = await createApproved()
    const { version } = await read(id)
    await createApproved({ name: 'Damaged' })
    startApp()
    await writeFile(file('damaged', 'manifest.json'), '{')
    const started = ['start counter']

    const refused = async (server: string, changes: Partial<Parameters<ServerService['callTool']>[1]>) => {
      const result = await service.callTool(server, { tool: 'add', args: '{}', version, ...changes })
      return result.ok ? 'called' : result.message
    }
    expect(await refused(id, { tool: 'drop' })).toBe('This server has no tool drop. Its tools: add.')
    expect(await refused(id, { tool: 'constructor' })).toBe('This server has no tool constructor. Its tools: add.')
    expect(await refused(id, { version: 'f'.repeat(64) })).toBe('The server changed after this call was checked. Read its tools again and repeat the call.')
    expect(await refused(id, { args: JSON.stringify({ text: 'x'.repeat(1_000_000) }) })).toBe('The arguments are longer than 1,000,000 characters.')
    expect(await refused('gone', {})).toBe('No local server has the id "gone".')
    expect(await refused('damaged', {})).toBe('The files of the local server "damaged" are damaged.')
    expect(await refused('../counter', {})).toBe('No local server has the id "../counter".')
    expect(runtime.log).toEqual(started)
  })

  it('runs on the version that the caller checked, also when an update arrives first', async () => {
    const id = await createApproved()
    const { version } = await read(id)

    const updated = update(id, { code: '// 2' })
    const called = service.callTool(id, { tool: 'add', args: '{}', version })

    await updated
    expect(await called).toMatchObject({ ok: false, message: expect.stringMatching(/^The server changed after this call was checked/) as unknown })
    expect(runtime.log).toEqual(['start counter', 'stop counter', 'start counter'])
  })

  it('refuses a call when 100 calls of the same server did not end, and takes one again after that', async () => {
    const id = await createApproved()
    const other = await createApproved({ name: 'Other' })
    let release = () => undefined as void
    const held = new Promise<void>((resolve) => (release = resolve))
    runtime.duringCall = (program) => (program.id === id ? held : Promise.resolve())

    const calls = Array.from({ length: MAX_OPEN_CALLS + 1 }, () => call(id))
    expect(await Promise.race(calls)).toEqual({ ok: false, message: '100 calls of this server did not end yet. Wait for one of them.' })
    expect(await call(other)).toMatchObject({ ok: true })

    release()
    expect((await Promise.all(calls)).filter(({ ok }) => ok)).toHaveLength(MAX_OPEN_CALLS)
    expect(await call(id)).toMatchObject({ ok: true })
  })
})

describe('the arguments of the calls that did not end', () => {
  it('have one limit together for each server', async () => {
    const id = await createApproved()
    const other = await createApproved({ name: 'Other' })
    let release = () => undefined as void
    const held = new Promise<void>((resolve) => (release = resolve))
    runtime.duringCall = (program) => (program.id === id ? held : Promise.resolve())
    const { version } = await read(id)
    const send = (server: string, length: number, of = version) => service.callTool(server, { tool: 'add', args: JSON.stringify({ text: 'x'.repeat(length - '{"text":""}'.length) }), version: of })

    const calls = Array.from({ length: MAX_OPEN_ARGUMENTS_LENGTH / MAX_ARGUMENTS_LENGTH }, () => send(id, MAX_ARGUMENTS_LENGTH))
    const full = { ok: false, message: 'The arguments of the calls that did not end yet are together longer than 2,000,000 characters. Wait for one of them.' }
    expect(await send(id, 20)).toEqual(full)
    expect(await send(other, MAX_ARGUMENTS_LENGTH, (await read(other)).version)).toMatchObject({ ok: true })

    release()
    expect(await Promise.all(calls)).toEqual(calls.map(() => ({ ok: true, json: '"called"' })))
    // Neither the calls that ended nor the one that the app refused count any more.
    expect(await Promise.all(calls.map(() => send(id, MAX_ARGUMENTS_LENGTH)))).toEqual(calls.map(() => ({ ok: true, json: '"called"' })))
  })

  // A caller behind IPC is not held by the type. A value without a length would turn the count into no number.
  it('are a text, and a value of another kind neither reaches the program nor switches the limit off', async () => {
    const id = await createApproved()
    let release = () => undefined as void
    const held = new Promise<void>((resolve) => (release = resolve))
    runtime.duringCall = () => held
    const { version } = await read(id)
    const send = (args: unknown) => service.callTool(id, { tool: 'add', args: args as string, version })
    const notText = { ok: false, message: 'The arguments are not a JSON text.' }

    const first = send('{}')
    expect(await send({ text: 'x' })).toEqual(notText)
    expect(await send(undefined)).toEqual(notText)
    // A little below the largest size, so that the open call above and two of these fit the limit, and a third does not.
    const large = JSON.stringify({ text: 'x'.repeat(MAX_ARGUMENTS_LENGTH - 100) })
    const results = Array.from({ length: MAX_OPEN_ARGUMENTS_LENGTH / MAX_ARGUMENTS_LENGTH + 1 }, () => send(large))
    release()

    expect((await Promise.all(results)).filter((result) => !result.ok)).toHaveLength(1)
    expect(await first).toEqual({ ok: true, json: '"called"' })
    expect(runtime.log.filter((line) => line.startsWith(`call ${id} `))).toHaveLength(1 + MAX_OPEN_ARGUMENTS_LENGTH / MAX_ARGUMENTS_LENGTH)
  })
})

describe('server_update', () => {
  it('stops the program, then saves the snapshot, and then starts the new program', async () => {
    const id = await createApproved()
    await set(id, 'count', '1')
    // The last change of the old program arrives while the app stops it.
    runtime.duringStop = async (program) => {
      expect(await readdir(join(folder.path, 'servers', id))).not.toContain('snapshot.json')
      expect((await read_('manifest.json')).includes('"updatedAt"')).toBe(true)
      await program.storage.change([{ request: 2, op: 'set', key: 'count', json: '2' }])
    }
    const read_ = (name: string) => readFile(file(id, name), 'utf8')

    await update(id, { code: '// 2' })

    expect(JSON.parse(await read_('snapshot.json'))).toEqual({ count: '2' })
    expect(runtime.log).toEqual(['start counter', 'stop counter', 'start counter'])
    expect(runtime.programs.get(id)!.code).toBe('// 2')
    expect(JSON.parse(await runtime.programs.get(id)!.storage.json())).toEqual({ count: '2' })
  })

  it('does not stop the program when the content is wrong or the same', async () => {
    const id = await createApproved()

    await expect(update(id, { code: 'const a = ;' })).rejects.toThrow('code, line 1')
    await expect(update(id, { upstream: [{ connector: 'mail', tool: 'send' }] })).rejects.toThrow('upstream.0')
    await update(id, { code: '// 1' })

    expect(runtime.log).toEqual(['start counter'])
  })

  it('stops the program and does not start the new one when the approval ends', async () => {
    const id = await createApproved()

    expect(await update(id, { tools: [tool('add'), tool('reset')] })).toMatchObject({ state: 'needs-approval' })
    expect(runtime.log).toEqual(['start counter', 'stop counter'])

    await approve(id)
    expect(runtime.log).toEqual(['start counter', 'stop counter', 'start counter'])
  })
})

describe('the data of a server', () => {
  it('belongs to one server', async () => {
    const [first, second] = [await createApproved({ name: 'First' }), await createApproved({ name: 'Second' })]

    await set(first, 'secret', '"a"')

    expect(await runtime.programs.get(second)!.storage.json()).toBe('{}\n')
    expect(await storageOf(second)).toEqual({})
    expect(await storageOf(first)).toEqual({ secret: '"a"' })
  })

  it('goes to a file and from there into another server, which starts again', async () => {
    const [first, second] = [await createApproved({ name: 'First' }), await createApproved({ name: 'Second' })]
    await set(first, 'notes', '["a"]')
    await set(second, 'old', '1')
    const path = join(folder.path, 'export.json')

    expect(await service.exportData(first, path)).toEqual({ ok: true, value: undefined })
    expect(runtime.log).toEqual(['start first', 'start second'])
    expect(await service.importData(second, path)).toMatchObject({ ok: true, value: { state: 'running' } })

    expect(runtime.log.slice(2)).toEqual(['stop second', 'start second'])
    expect(await storageOf(second)).toEqual({ notes: '["a"]' })
    expect(await runtime.programs.get(second)!.storage.json()).toBe('{"notes":"[\\"a\\"]"}\n')
    expect(await readdir(join(folder.path, 'servers', second))).not.toContain('snapshot.json')
  })

  it('stays when the import file is wrong, and the program runs on', async () => {
    const id = await createApproved()
    await set(id, 'count', '1')
    const path = join(folder.path, 'export.json')
    await writeFile(path, '{"count":"2"}')

    expect(await service.importData(id, path)).toMatchObject({ ok: false, error: { kind: 'file', problem: expect.stringContaining('wrong format') as unknown } })
    expect(await service.importData(id, join(folder.path, 'gone.json'))).toEqual({ ok: false, error: { kind: 'file', problem: 'The file does not exist.' } })

    expect(await storageOf(id)).toEqual({ count: '1' })
    expect(runtime.log).toEqual(['start counter'])
  })

  it('goes back to the snapshot of the last update, as often as the user wants', async () => {
    const id = await createApproved()
    expect(await service.restoreData(id)).toEqual({ ok: false, error: { kind: 'no-snapshot', id } })
    await set(id, 'count', '1')
    await update(id, { code: '// 2' })

    for (const json of ['2', '3']) {
      await set(id, 'count', json)
      expect(await service.restoreData(id)).toMatchObject({ ok: true, value: { state: 'running' } })
      expect(await storageOf(id)).toEqual({ count: '1' })
      expect(JSON.parse(await runtime.programs.get(id)!.storage.json())).toEqual({ count: '1' })
    }
  })

  it('makes a server run again that did not start because of its data', async () => {
    const id = await createApproved()
    await update(id, { code: '// 2' })
    await writeFile(file(id, 'storage.json'), 'damaged')
    startApp()

    expect(await read(id)).toMatchObject({ state: 'error' })
    expect(await service.exportData(id, join(folder.path, 'export.json'))).toMatchObject({ ok: false, error: { kind: 'file' } })
    expect(await service.restoreData(id)).toMatchObject({ ok: true, value: { state: 'running' } })
  })

  it('keeps the last good snapshot when the app cannot read the storage, and sends the agent on no wrong way', async () => {
    const id = await createApproved()
    await set(id, 'good', '1')
    await update(id, { code: '// 2' })
    await writeFile(file(id, 'storage.json'), 'damaged')
    startApp()

    const updated = await update(id, { code: '// 3' })

    expect(updated).toMatchObject({ result: 'updated', state: 'error', reason: expect.stringContaining('Import or restore its data.') as unknown })
    expect(updated.note).toContain('No server_update corrects that.')
    expect(JSON.parse(await readFile(file(id, 'snapshot.json'), 'utf8'))).toEqual({ good: '1' })
    expect(await service.restoreData(id)).toMatchObject({ ok: true, value: { state: 'running' } })
    expect(await storageOf(id)).toEqual({ good: '1' })
  })

  it.each(['gone', '..', '../..', 'counter/', ''])('is out of reach for the id %j', async (id) => {
    await createApproved()
    const path = join(folder.path, 'export.json')
    const notFound = { ok: false, error: { kind: 'not-found', id } }

    expect(await service.exportData(id, path)).toEqual(notFound)
    expect(await service.importData(id, path)).toEqual(notFound)
    expect(await service.restoreData(id)).toEqual(notFound)
    expect(await service.remove(id)).toEqual(notFound)

    expect(await readdir(folder.path)).toEqual(['servers'])
    expect(await readdir(join(folder.path, 'servers'))).toEqual(['counter'])
  })
})

describe('remove', () => {
  it('stops the server, deletes its folder and no other one, and frees the id', async () => {
    const [id, other] = [await createApproved(), await createApproved({ name: 'Other' })]
    await set(id, 'count', '1')
    await update(id, { code: '// 2' })
    const before = await readdir(join(folder.path, 'servers', other))

    expect(await service.remove(id)).toEqual({ ok: true, value: undefined })

    expect(runtime.log.at(-1)).toBe('stop counter')
    expect(await readdir(join(folder.path, 'servers'))).toEqual([other])
    expect(await readdir(join(folder.path, 'servers', other))).toEqual(before)
    expect(await service.read(id)).toEqual({ ok: false, error: { kind: 'not-found', id } })

    // The new server has the same id and content, and neither the approval nor the data of the old one.
    expect(await create({ code: '// 2' })).toBe(id)
    expect(await read(id)).toMatchObject({ state: 'needs-approval' })
    expect(await storageOf(id)).toEqual({})
  })

  it('also deletes a server whose files are damaged', async () => {
    const id = await createApproved()
    await writeFile(file(id, 'manifest.json'), '{')

    expect(await service.remove(id)).toEqual({ ok: true, value: undefined })
    expect(runtime.log.at(-1)).toBe('stop counter')
    expect(await readdir(join(folder.path, 'servers'))).toEqual([])
  })

  it('also deletes a folder without a manifest, and frees its id', async () => {
    const other = await createApproved({ name: 'Other' })
    await mkdir(join(folder.path, 'servers', 'counter', 'rest'), { recursive: true })
    expect(await create()).toBe('counter-2')

    expect(await service.remove('counter')).toEqual({ ok: true, value: undefined })

    expect((await readdir(join(folder.path, 'servers'))).sort()).toEqual(['counter-2', other])
    expect(await create()).toBe('counter')
  })

  it('deletes only the link when a link has the name of a server', async () => {
    await create({ name: 'Other' })
    const target = join(folder.path, 'documents')
    await mkdir(target)
    await writeFile(join(target, 'letter.txt'), 'keep')
    await symlink(target, join(folder.path, 'servers', 'counter'))

    expect(await service.remove('counter')).toEqual({ ok: true, value: undefined })

    expect(await readdir(join(folder.path, 'servers'))).toEqual(['other'])
    expect(await readFile(join(target, 'letter.txt'), 'utf8')).toBe('keep')
  })
})
