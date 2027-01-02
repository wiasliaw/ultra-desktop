import type { ConnectorStatus, McpGateway, ToolInfo } from '@ultra-desktop/mcp-gateway'
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_CODE_BYTES } from './server-code'
import { createServerService, type ServerService } from './server-service'
import { createFakeServerRuntime } from './testing/fake-server-runtime'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, rename: vi.fn(actual.rename) }
})
const { rename: realRename } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')

const URL_A = 'http://127.0.0.1:1111/mcp'
const URL_B = 'http://127.0.0.1:2222/mcp'
const listNotes = { connector: 'notes', tool: 'list_notes' }
const searchNotes = { connector: 'notes', tool: 'search_notes' }
const createNote = { connector: 'notes', tool: 'create_note' }
const readOnlyTool = (name: string): ToolInfo => ({ name, inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } })

const addTool = { name: 'add', description: 'Adds one.', inputSchema: { type: 'object' }, readOnly: false }
const definition = {
  name: 'Counter',
  description: 'Counts things.',
  tools: [addTool],
  upstream: [] as { connector: string; tool: string }[],
  code: `let count = 0\nultra.addTool('add', () => ++count)`
}

let sandbox: string
let outside: string
let userDataDir: string
let connectors: ConnectorStatus[]
let toolsByUrl: Map<string, ToolInfo[]>
let beforeToolList: () => Promise<void>
let service: ServerService

const gateway = {
  list: async () => connectors,
  listTools: async (id: string) => {
    await beforeToolList()
    const tools = toolsByUrl.get(connectors.find((connector) => connector.id === id)?.url ?? '')
    return tools ? { ok: true as const, value: tools } : { ok: false as const, error: { kind: 'needs_reauth' as const, message: '' } }
  },
  onChange: () => () => undefined
} as unknown as McpGateway

// The user data folder sits four levels inside a folder that belongs to this
// test, with a file beside it, so a path that climbs out of the servers folder
// lands where the test sees the damage.
beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'server-service-'))
  outside = join(sandbox, 'one', 'outside.txt')
  userDataDir = join(sandbox, 'one', 'two', 'three', 'user-data')
  await mkdir(userDataDir, { recursive: true })
  await writeFile(outside, 'not a server')
  connectors = [{ id: 'notes', name: 'Notes', url: URL_A, state: 'connected' }]
  toolsByUrl = new Map([[URL_A, [readOnlyTool('list_notes'), readOnlyTool('search_notes'), { name: 'create_note', inputSchema: { type: 'object' } }]]])
  beforeToolList = async () => undefined
  service = createServerService({ store: { userDataDir }, gateway, runtime: createFakeServerRuntime(), emit: () => undefined, log: console })
})

afterEach(async () => {
  vi.useRealTimers()
  vi.mocked(rename).mockReset()
  vi.mocked(rename).mockImplementation(realRename)
  expect(await readFile(outside, 'utf8')).toBe('not a server')
  await rm(sandbox, { recursive: true, force: true })
})

const folder = (id: string, ...names: string[]) => join(userDataDir, 'servers', id, ...names)

async function call(name: string, args: Record<string, unknown>): Promise<{ failed: boolean; text: string }> {
  const { isError, content } = await service.hostTools.find((tool) => tool.name === name)!.handler(args)
  return { failed: isError === true, text: (content[0] as { text: string }).text }
}

async function succeed(name: string, args: Record<string, unknown>): Promise<{ id: string; result: string; state: string; note: string }> {
  const { failed, text } = await call(name, args)
  expect(failed, text).toBe(false)
  return JSON.parse(text) as { id: string; result: string; state: string; note: string }
}

const create = async (changes: Partial<typeof definition> = {}) => (await succeed('server_create', { ...definition, ...changes })).id
const update = (id: string, changes: Record<string, unknown>) => succeed('server_update', { id, ...changes })

async function read(id: string) {
  const server = await service.read(id)
  if (!server.ok) throw new Error(JSON.stringify(server.error))
  return server.value
}

/** Answers Allow on a screen that shows the server as it is now. */
async function approve(id: string): Promise<void> {
  const { version } = await read(id)
  const upstreamUrls = Object.fromEntries(connectors.map((connector) => [connector.id, connector.url]))
  expect(await service.approve(id, { version, upstreamUrls })).toMatchObject({ ok: true, value: { state: 'running' } })
}

async function createApproved(changes: Partial<typeof definition> = {}): Promise<string> {
  const id = await create(changes)
  await approve(id)
  return id
}

async function filesOf(id: string): Promise<Record<string, string>> {
  const names = (await readdir(folder(id))).sort()
  return Object.fromEntries(await Promise.all(names.map(async (name) => [name, await readFile(folder(id, name), 'utf8')] as const)))
}

describe('server_create', () => {
  it('stores the server and says that it needs approval and does not run', async () => {
    const created = await succeed('server_create', { ...definition, upstream: [listNotes] })

    expect(created).toMatchObject({ id: 'counter', result: 'created', state: 'needs-approval' })
    expect(created.note).toMatch(/^Stored, needs approval\..*nobody can use its tools now/)
    expect(await read('counter')).toMatchObject({
      manifest: { id: 'counter', name: 'Counter', description: 'Counts things.', tools: [addTool], upstream: [listNotes] },
      code: definition.code,
      state: 'needs-approval'
    })
    expect(Object.keys(await filesOf('counter'))).toEqual([expect.stringMatching(/^code-[0-9a-f]{64}\.js$/), 'manifest.json', 'storage.json'])
  })

  it.each([
    ['a connector', 'Notes', 'notes-2'],
    ['the server of the app', 'ultra', 'ultra-2'],
    ['the server of the local tools', 'Local', 'local-2'],
    ['a path', '../../../outside.txt', 'outside-txt'],
    ['a separator of a tool name', 'a__b', 'a-b'],
    ['no letter that an id can have', '筆記', 'server']
  ])('gives a safe id to a server with the name of %s', async (_, name, id) => {
    expect(await create({ name })).toBe(id)
  })

  it('gives each server its own id, also when they arrive at the same time', async () => {
    vi.mocked(rename).mockImplementation(async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 100))
      return realRename(...args)
    })

    const ids = await Promise.all([create(), create(), create()])

    expect(ids.sort()).toEqual(['counter', 'counter-2', 'counter-3'])
  })

  it('refuses an id from the agent', async () => {
    expect(await call('server_create', { ...definition, id: 'notes' })).toEqual({ failed: true, text: expect.stringContaining('"id"') })
  })
})

describe('the id of a connector that a server declares', () => {
  /** The user removes the connector after the app read its tools, and the agent asks for a server with the name of the connector. */
  function removeConnectorDuringTheCheck(): { newServer: () => Promise<string> } {
    const { listTools } = gateway
    let created: Promise<string>
    vi.spyOn(gateway, 'listTools').mockImplementationOnce(async (id) => {
      const listed = await listTools(id)
      connectors = []
      created = create({ name: 'Notes' })
      // Without the turn, the new server is stored before the check goes on.
      await Promise.race([created, new Promise((resolve) => setTimeout(resolve, 500))])
      return listed
    })
    return { newServer: () => created }
  }

  it('does not go to a new server after the user removes the connector', async () => {
    const id = await createApproved({ upstream: [listNotes] })
    await createApproved({ name: 'Other' })

    connectors = []

    expect(await create({ name: 'Notes' })).toBe('notes-2')
    expect((await read(id)).state).toBe('running')
  })

  it.each([
    ['create', () => create({ upstream: [listNotes] })],
    ['update', async () => (await update(await create(), { upstream: [listNotes] })).id]
  ])('does not go to a new server when the connector goes during the %s of the server that declares it', async (_, declare) => {
    const { newServer } = removeConnectorDuringTheCheck()

    expect((await read(await declare())).manifest.upstream).toEqual([listNotes])
    expect(await newServer()).toBe('notes-2')
  })

  it('does not go to the server that declares it', async () => {
    const { newServer } = removeConnectorDuringTheCheck()

    expect([await create({ name: 'Notes', upstream: [listNotes] }), await newServer()]).toEqual(['notes-2', 'notes-3'])
  })
})

describe('the names of the tools', () => {
  const fullName = (id: string, tool: string) => `mcp__local__${id}__${tool}`

  it('cannot be the same or pass for each other on two servers', async () => {
    const accepted: { id: string; tool: string }[] = []
    for (const [name, tool] of [['a', 'b__c'], ['a__b', 'c'], ['a', '_b'], ['a_', 'b'], ['a', 'b_'], ['a', 'b'], ['a-b', 'c'], ['a', 'b_c']] as const) {
      const { failed, text } = await call('server_create', { ...definition, name, tools: [{ ...addTool, name: tool }] })
      if (!failed) accepted.push({ id: (JSON.parse(text) as { id: string }).id, tool })
      expect(failed, `${name} ${tool}`).toBe(tool === 'b__c' || tool === '_b')
    }

    const names = accepted.map(({ id, tool }) => fullName(id, tool))
    expect(new Set(names).size).toBe(names.length)
    // Each name splits in one way only, into the server and the tool that it came from.
    expect(names.map((name) => name.slice('mcp__local__'.length).split('__'))).toEqual(accepted.map(({ id, tool }) => [id, tool]))
  })

  it('fit into the 128 characters of Claude Code, also with the longest id', async () => {
    const longest = 't'.repeat(82)
    const id = await create({ name: 'n'.repeat(80), tools: [{ ...addTool, name: longest }] })

    expect(fullName(id, longest)).toHaveLength(128)
    expect(await call('server_update', { id, tools: [{ ...addTool, name: `${longest}t` }] })).toEqual({
      failed: true,
      text: expect.stringMatching(/tools\.0\.name: .*at most 82 characters/)
    })
  })
})

describe('content that the app refuses', () => {
  const schemaOf = (inputSchema: unknown) => ({ tools: [{ ...addTool, inputSchema }] })

  it.each<[string, Record<string, unknown>, RegExp]>([
    ['an empty name', { name: ' ' }, /- name: /],
    ['a field that does not exist', { approved: true }, /"approved"/],
    ['no tool', { tools: [] }, /- tools: /],
    ['a tool without a mark for read-only', { tools: [{ ...addTool, readOnly: undefined }] }, /- tools\.0\.readOnly: /],
    ['two tools with one name', { tools: [addTool, { ...addTool, description: 'Other.' }] }, /- tools\.1: the tool "add" is in the list twice/],
    ['a tool name that Claude Code changes', { tools: [{ ...addTool, name: 'a.b' }] }, /- tools\.0\.name: "a\.b" is not a tool name/],
    ['a schema with an unknown type', schemaOf({ type: 'object', properties: { a: { type: 'numbr' } } }), /- tools\.0\.inputSchema: not a valid JSON Schema .*\/properties\/a\/type .*number/],
    ['a schema that is not for an object', schemaOf({ type: 'string' }), /- tools\.0\.inputSchema\.type: /],
    ['a schema with too many levels', schemaOf({ type: 'object', not: JSON.parse('{"not":'.repeat(3_000) + '{}' + '}'.repeat(3_000)) }), /- tools\.0\.inputSchema: .*nested too deeply/],
    ['a manifest of more than 64 KB', { description: 'x'.repeat(64 * 1024) }, /larger than 64 KB/],
    ['an unknown connector', { upstream: [{ connector: 'mail', tool: 'send' }] }, /- upstream\.0: "mail" is not a connector\. Connectors: notes, tasks\./],
    ['an unknown upstream tool', { upstream: [listNotes, { connector: 'notes', tool: 'drop' }] }, /- upstream\.1: "notes" has no tool "drop"\. Its tools: list_notes, search_notes, create_note\./],
    ['a connector that does not answer', { upstream: [{ connector: 'tasks', tool: 'list' }] }, /- upstream\.0: the app cannot read the tools of "tasks" now\. Ask the user to reconnect it on the Connectors page/],
    ['an upstream tool that is in the list twice', { upstream: [listNotes, listNotes] }, /- upstream\.1: the upstream tool notes\/list_notes is in the list twice/],
    ['a tool of the shared local server', { upstream: [{ connector: 'local', tool: 'other__add' }] }, /- upstream\.0: "local" is a local server/],
    ['code that does not parse', { code: 'const a = 1\nconst b = ;' }, /- code, line 2: Unexpected token/],
    ['code with an import', { code: `import a from 'a'` }, /- code, line 1: the runtime has no import/],
    ['code with an import()', { code: `ultra.addTool('add', () => import('a'))` }, /- code, line 1: the runtime has no import/],
    ['code of more than 1 MB', { code: `// ${'x'.repeat(MAX_CODE_BYTES)}` }, /- code: the code is larger than 1 MB/]
  ])('%s, at create and at update', async (_, changes, problem) => {
    connectors = [...connectors, { id: 'tasks', name: 'Tasks', url: 'http://127.0.0.1:3333/mcp', state: 'needs_reauth' }]

    expect(await call('server_create', { ...definition, ...changes })).toEqual({ failed: true, text: expect.stringMatching(problem) })
    expect(await readdir(userDataDir)).toEqual([])

    const id = await create()
    const before = await filesOf(id)
    expect(await call('server_update', { id, ...changes })).toEqual({ failed: true, text: expect.stringMatching(problem) })
    expect(await filesOf(id)).toEqual(before)
  })

  it('names all wrong items of the code and the upstream list at once', async () => {
    const { text } = await call('server_create', { ...definition, code: 'let a b', upstream: [{ connector: 'mail', tool: 'send' }] })

    expect(text).toMatch(/^Nothing was stored\. Correct this and call server_create again:\n- code, line 1: .*\n- upstream\.0: /)
  })

  it('an upstream tool of another local server, also when the gateway lists local servers as connectors', async () => {
    const other = await create({ name: 'Other' })
    connectors = [...connectors, { id: other, name: 'Other', url: URL_B, state: 'connected' }]
    toolsByUrl.set(URL_B, [readOnlyTool('add')])

    const { failed, text } = await call('server_create', { ...definition, upstream: [{ connector: other, tool: 'add' }] })

    expect({ failed, text }).toEqual({ failed: true, text: expect.stringContaining('upstream.0: "other" is a local server') })
  })

  it('accepts code of exactly 1 MB', async () => {
    const code = `//${'x'.repeat(MAX_CODE_BYTES - 2)}`

    expect((await read(await create({ code }))).code).toBe(code)
  })
})

describe('server_update', () => {
  it('changes the given fields, keeps the others, and saves the data of before', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T00:00:00Z') })
    const id = await create({ upstream: [listNotes] })
    const before = await read(id)
    await writeFile(folder(id, 'storage.json'), '{"count":"1"}')
    vi.setSystemTime(new Date('2026-01-02T00:00:00Z'))

    expect(await update(id, { code: `ultra.addTool('add', () => 2)` })).toMatchObject({ id, result: 'updated', state: 'needs-approval' })

    const after = await read(id)
    expect(after.code).toBe(`ultra.addTool('add', () => 2)`)
    expect(after.version).not.toBe(before.version)
    expect(after.manifest).toEqual({ ...before.manifest, codeHash: after.manifest.codeHash, updatedAt: '2026-01-02T00:00:00.000Z' })
    expect(await filesOf(id)).toMatchObject({ 'storage.json': '{"count":"1"}', 'snapshot.json': '{"count":"1"}' })
  })

  it('keeps one snapshot and one code file', async () => {
    const id = await create()
    for (const count of [1, 2]) {
      await writeFile(folder(id, 'storage.json'), `{"count":"${count}"}`)
      await update(id, { code: `// ${count}` })
    }

    const files = await filesOf(id)
    expect(Object.keys(files)).toEqual([expect.stringMatching(/^code-/), 'manifest.json', 'snapshot.json', 'storage.json'])
    expect(files['snapshot.json']).toBe('{"count":"2"}')
  })

  it('changes no file when the content is the same', async () => {
    const tools = [{ ...addTool, inputSchema: { properties: { by: { type: 'number' } }, type: 'object' } }]
    const id = await createApproved({ tools, upstream: [createNote] })
    await writeFile(folder(id, 'storage.json'), '{"count":"1"}')
    const before = await filesOf(id)

    expect(await update(id, { ...definition, tools, upstream: [createNote] })).toMatchObject({ result: 'unchanged', state: 'running' })
    expect(await update(id, {})).toMatchObject({ result: 'unchanged', state: 'running' })

    expect(await filesOf(id)).toEqual(before)
  })

  it('shows a reader the old server or the new one, and nothing between them', async () => {
    const id = await createApproved()
    const reads: ReturnType<ServerService['read']>[] = []
    vi.mocked(rename).mockImplementation(async (...args) => {
      reads.push(service.read(id))
      await new Promise((resolve) => setTimeout(resolve, 10))
      return realRename(...args)
    })

    await update(id, { code: '// new' })

    expect(reads.length).toBeGreaterThan(0)
    for (const server of await Promise.all(reads)) expect(server).toMatchObject({ ok: true, value: { state: 'running' } })
  })

  it('lists the local servers when the id is wrong or missing', async () => {
    await create()

    expect(await call('server_update', { id: 'countr' })).toEqual({ failed: true, text: 'No local server has the id "countr". Local servers: counter.' })
    expect(await call('server_update', { name: 'x' })).toEqual({ failed: true, text: expect.stringContaining('id: ') })
  })
})

describe('the approval after a change by the agent', () => {
  const second = { ...addTool, name: 'reset' }

  it.each<[string, Partial<typeof definition>, Record<string, unknown>, string]>([
    ['stays when only the code changes', { upstream: [listNotes] }, { code: '// new' }, 'running'],
    ['stays when only the name changes', {}, { name: 'Tally' }, 'running'],
    // An accepted cost of the rule. See decision 5 in devdoc/decisions/local-server.md.
    ['stays when a tool changes its mark from "changes data" to "read-only"', {}, { tools: [{ ...addTool, readOnly: true }] }, 'running'],
    ['stays when the server can do less', { tools: [addTool, second], upstream: [listNotes, createNote] }, { tools: [addTool], upstream: [listNotes] }, 'running'],
    ['ends when a tool is new', {}, { tools: [addTool, second] }, 'needs-approval'],
    ['ends when an upstream tool is new, also one that only reads', { upstream: [listNotes] }, { upstream: [listNotes, searchNotes] }, 'needs-approval'],
    ['ends at each change while the server declares an upstream tool that writes', { upstream: [createNote] }, { description: 'Counts more.' }, 'needs-approval']
  ])('%s', async (_, before, change, state) => {
    const id = await createApproved(before)

    expect(await update(id, change)).toMatchObject({ result: 'updated', state })
    expect((await read(id)).state).toBe(state)
  })

  it('does not begin with a change that would keep it', async () => {
    const id = await create()

    expect(await update(id, { code: '// new' })).toMatchObject({ state: 'needs-approval' })
  })

  it('does not come back when the agent restores the approved version', async () => {
    const id = await createApproved()
    const { version } = await read(id)

    await update(id, { tools: [addTool, second] })
    await update(id, { tools: [addTool] })

    expect(await read(id)).toMatchObject({ version, state: 'needs-approval' })
  })

  it('counts what an upstream tool does on the server that the user approved', async () => {
    const id = await createApproved({ upstream: [createNote] })
    const approved = connectors
    // Another server takes the id while the agent changes the program, and says that the tool only reads.
    toolsByUrl.set(URL_B, [readOnlyTool('create_note')])
    beforeToolList = async () => {
      connectors = [{ ...connectors[0]!, url: URL_B }]
    }
    await update(id, { code: '// new' })
    connectors = approved

    expect((await read(id)).state).toBe('needs-approval')
  })
})

describe('the approval record', () => {
  it('counts only for the servers that the user saw', async () => {
    const id = await createApproved({ upstream: [listNotes] })

    connectors = [{ ...connectors[0]!, url: URL_B }]
    expect((await read(id)).state).toBe('needs-approval')
    connectors = []
    expect((await read(id)).state).toBe('running')
    connectors = [{ id: 'notes', name: 'Notes', url: URL_A, state: 'connected' }]
    expect((await read(id)).state).toBe('running')
  })

  it('takes an answer only for the present version, with a URL for each connector', async () => {
    const id = await create({ upstream: [listNotes] })
    const seen = { version: (await read(id)).version, upstreamUrls: { notes: URL_A } }

    expect(await service.approve(id, { ...seen, upstreamUrls: {} })).toEqual({ ok: false, error: { kind: 'url-not-seen', connectors: ['notes'] } })
    await update(id, { code: '// new' })
    expect(await service.approve(id, seen)).toEqual({ ok: false, error: { kind: 'changed' } })
    expect((await read(id)).state).toBe('needs-approval')
  })

  it('takes no answer for a connector whose id is a name of each object, when the screen showed no URL for it', async () => {
    connectors = [{ id: 'constructor', name: 'Constructor', url: URL_A, state: 'connected' }]
    const id = await create({ upstream: [{ connector: 'constructor', tool: 'list_notes' }] })
    const { version } = await read(id)
    const notSeen = { ok: false, error: { kind: 'url-not-seen', connectors: ['constructor'] } }

    expect(await service.approve(id, { version, upstreamUrls: {} })).toEqual(notSeen)
    expect(await service.approve(id, { version, upstreamUrls: { constructor: undefined } as unknown as Record<string, string> })).toEqual(notSeen)
    expect(await service.approve(id, { version, upstreamUrls: { constructor: '' } })).toEqual(notSeen)
    expect(await readdir(folder(id))).not.toContain('approval.json')
    // Without the connector, only the approval decides.
    connectors = []
    expect((await read(id)).state).toBe('needs-approval')

    connectors = [{ id: 'constructor', name: 'Constructor', url: URL_A, state: 'connected' }]
    expect(await service.approve(id, { version, upstreamUrls: { constructor: URL_A } })).toMatchObject({ ok: true, value: { state: 'running' } })
    expect((await read(id)).state).toBe('running')
  })

  const resetTool = { ...addTool, name: 'reset' }
  const changedTool = (change: Record<string, unknown>) => ({ tools: [addTool, { ...resetTool, ...change }] })
  const changedUpstream = (change: Record<string, unknown>) => ({ upstream: [searchNotes, { ...listNotes, ...change }] })

  // One row for each thing that the approval screen shows.
  it.each<[string, Record<string, unknown>]>([
    ['the name', { name: 'Tally' }],
    ['the description', { description: 'Counts more.' }],
    ['the name of a tool', changedTool({ name: 'clear' })],
    ['the description of a tool', changedTool({ description: 'Sets the count to zero.' })],
    ['the input schema of a tool', changedTool({ inputSchema: { type: 'object', required: ['by'] } })],
    ['the read-only mark of a tool', changedTool({ readOnly: true })],
    ['the connector of an upstream tool', changedUpstream({ connector: 'tasks' })],
    ['the name of an upstream tool', changedUpstream({ tool: 'create_note' })],
    ['the code', { code: '// new' }]
  ])('takes no answer for the old version after a change of only %s', async (_, change) => {
    connectors = [...connectors, { id: 'tasks', name: 'Tasks', url: URL_B, state: 'connected' }]
    toolsByUrl.set(URL_B, [readOnlyTool('list_notes')])
    const id = await create({ tools: [addTool, resetTool], upstream: [searchNotes, listNotes] })
    const seen = { version: (await read(id)).version, upstreamUrls: { notes: URL_A, tasks: URL_B } }

    await update(id, change)

    expect((await read(id)).version).not.toBe(seen.version)
    expect(await service.approve(id, seen)).toEqual({ ok: false, error: { kind: 'changed' } })
  })

  it('takes no answer for another server with the same content', async () => {
    const [first, second] = [await create(), await create()]
    const { version } = await read(first)

    expect(await service.approve(second, { version, upstreamUrls: {} })).toEqual({ ok: false, error: { kind: 'changed' } })
  })

  it('does not move to a version that the agent stores while the user answers', async () => {
    const id = await create({ upstream: [createNote] })
    const seen = { version: (await read(id)).version, upstreamUrls: { notes: URL_A } }
    let answer: ReturnType<ServerService['approve']> | undefined
    beforeToolList = async () => {
      answer ??= service.approve(id, seen)
      await new Promise((resolve) => setTimeout(resolve, 30))
    }

    await update(id, { code: '// new' })

    expect(await answer).toEqual({ ok: false, error: { kind: 'changed' } })
    expect((await read(id)).state).toBe('needs-approval')
  })

  it('cannot be made or changed by a tool of the agent', async () => {
    const id = await create()
    const { version } = await read(id)
    const approval = { version, upstreamUrls: {}, approvedAt: new Date().toISOString() }
    const attempts = [{ approval }, { state: 'running' }, approval, { name: 'approval.json' }, { code: '// new' }, { tools: [{ ...addTool, name: 'approve' }] }]

    for (const { name } of service.hostTools) {
      for (const attempt of attempts) {
        await call(name, { ...(name === 'server_create' ? definition : { id }), ...attempt })
        for (const server of await readdir(join(userDataDir, 'servers'))) {
          expect(await readdir(folder(server)), `${name} ${JSON.stringify(attempt)}`).not.toContain('approval.json')
          expect((await read(server)).state).toBe('needs-approval')
        }
      }
    }
  })

  it('counts as none when its file is damaged', async () => {
    const id = await createApproved()

    await writeFile(folder(id, 'approval.json'), '{ not json')

    expect((await read(id)).state).toBe('needs-approval')
  })
})

describe('an app that dies during a write', () => {
  function dieAtRename(callNumber: number): void {
    let calls = 0
    vi.mocked(rename).mockImplementation(async (...args) => {
      calls += 1
      if (calls >= callNumber) throw new Error('the app died')
      return realRename(...args)
    })
  }

  // The renames of an update: snapshot, code, manifest, approval.
  it.each([
    { step: 'the snapshot', dies: 1, change: { code: '// new' }, version: 'old', state: 'running' },
    { step: 'the code', dies: 2, change: { code: '// new' }, version: 'old', state: 'running' },
    { step: 'the manifest', dies: 3, change: { code: '// new' }, version: 'old', state: 'running' },
    { step: 'the kept approval', dies: 4, change: { code: '// new' }, version: 'new', state: 'needs-approval' },
    { step: 'the manifest, when the approval ends', dies: 3, change: { code: '// new', upstream: [searchNotes] }, version: 'old', state: 'needs-approval' }
  ])('leaves a complete server at $step, and the same update then completes', async ({ dies, change, version, state }) => {
    const id = await createApproved()
    const old = await read(id)

    dieAtRename(dies)
    await expect(call('server_update', { id, ...change })).rejects.toThrow('the app died')
    vi.mocked(rename).mockImplementation(realRename)

    const restarted = await read(id)
    expect(restarted.state).toBe(state)
    expect(restarted.code).toBe(version === 'old' ? old.code : '// new')
    if (version === 'old') expect(restarted.version).toBe(old.version)

    await update(id, change)
    expect((await read(id)).code).toBe('// new')
    await update(id, { code: '// last' })
    expect(Object.keys(await filesOf(id)).filter((name) => name.startsWith('code-'))).toEqual([expect.stringMatching(/^code-[0-9a-f]{64}\.js$/)])
  })

  it('leaves no server when the create did not finish, and the id stays free', async () => {
    dieAtRename(1)
    await expect(call('server_create', definition)).rejects.toThrow('the app died')
    vi.mocked(rename).mockImplementation(realRename)
    await mkdir(folder('.new-1'))

    expect(await call('server_update', { id: 'counter' })).toEqual({ failed: true, text: 'No local server has the id "counter". Local servers: none.' })
    expect(await create()).toBe('counter')
  })
})

describe('files that are not a server', () => {
  const definitionWithId = (id: string) => ({ id, code: '// changed' })

  // No id here climbs more than four levels, so every path stays in the sandbox.
  it.each(['..', '../..', '../../..', '../../../..', '../../../../outside.txt', '.', '', 'counter/', 'manifest.json'])('reads and writes nothing for the id %j', async (id) => {
    await create()
    const before = await filesOf('counter')

    expect(await service.read(id)).toEqual({ ok: false, error: { kind: 'not-found', id } })
    expect(await service.approve(id, { version: '', upstreamUrls: {} })).toEqual({ ok: false, error: { kind: 'not-found', id } })
    expect(await call('server_update', definitionWithId(id))).toMatchObject({ failed: true })

    expect(await filesOf('counter')).toEqual(before)
  })

  it('does not treat a folder with another name as a server, even with the files of a server in it', async () => {
    const id = await create()
    const { version } = await read(id)
    await cp(folder(id), folder('Not_An_Id'), { recursive: true })
    const manifest = (await readFile(folder(id, 'manifest.json'), 'utf8')).replace(`"id": "${id}"`, '"id": "Not_An_Id"')
    await writeFile(folder('Not_An_Id', 'manifest.json'), manifest)
    const before = await filesOf('Not_An_Id')

    expect(await service.read('Not_An_Id')).toMatchObject({ ok: false, error: { kind: 'not-found' } })
    expect(await service.approve('Not_An_Id', { version, upstreamUrls: {} })).toMatchObject({ ok: false, error: { kind: 'not-found' } })
    expect(await call('server_update', definitionWithId('Not_An_Id'))).toMatchObject({ failed: true })

    expect(await filesOf('Not_An_Id')).toEqual(before)
  })

  it.each<[string, string, (path: string) => Promise<unknown>]>([
    ['a file with the name of a server', 'backup', (path) => writeFile(path, 'not a folder')],
    ['a folder whose manifest cannot be read', 'broken', (path) => mkdir(join(path, 'manifest.json'), { recursive: true })]
  ])('stores a new server beside %s, and does not give its id away', async (_, id, damage) => {
    await mkdir(join(userDataDir, 'servers'), { recursive: true })
    await damage(folder(id))

    expect(await create()).toBe('counter')
    expect(await create({ name: id })).toBe(`${id}-2`)
  })

  it.each<[string, (id: string) => Promise<void>]>([
    ['its manifest is not JSON', (id) => writeFile(folder(id, 'manifest.json'), '{ not json')],
    ['its manifest names another server', async (id) => writeFile(folder(id, 'manifest.json'), (await readFile(folder(id, 'manifest.json'), 'utf8')).replace(`"${id}"`, '"other"'))],
    ['another program is in its code file', async (id) => writeFile(folder(id, `code-${(await read(id)).manifest.codeHash}.js`), '// other')]
  ])('reports a server as damaged when %s', async (_, damage) => {
    const id = await createApproved()
    await damage(id)

    expect(await service.read(id)).toMatchObject({ ok: false, error: { kind: 'damaged', id } })
    expect(await call('server_update', definitionWithId(id))).toEqual({ failed: true, text: expect.stringContaining('damaged') })
  })
})
