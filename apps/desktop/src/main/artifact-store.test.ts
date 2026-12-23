import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createArtifact,
  deleteArtifact,
  isDeclared,
  listArtifacts,
  readApprovedTools,
  readArtifact,
  writeApprovedTools,
  updateArtifact,
  type ArtifactManifest,
  type ArtifactStore,
  type ToolRef,
  directChild
} from './artifact-store'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, rename: vi.fn(actual.rename) }
})

const { rename: realRename } =
  await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')

const listNotes: ToolRef = { connector: 'notes', tool: 'list_notes' }
const createNote: ToolRef = { connector: 'notes', tool: 'create_note' }

let store: ArtifactStore
let sandbox: string
let outside: string

// The user data folder sits four levels inside a folder that belongs to this
// test, with a file beside it. A path that climbs out of the artifacts folder
// then lands inside the sandbox, where the test sees the damage. It must never
// reach a folder that the test does not own: with the user data folder
// directly in the temp folder, one broken id check deletes the temp folder of
// the machine.
beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'artifact-store-'))
  outside = join(sandbox, 'one', 'outside.txt')
  store = { userDataDir: join(sandbox, 'one', 'two', 'three', 'user-data') }
  await mkdir(store.userDataDir, { recursive: true })
  await writeFile(outside, 'not an artifact')
})

afterEach(async () => {
  vi.useRealTimers()
  vi.mocked(rename).mockReset()
  await rm(sandbox, { recursive: true, force: true })
})

async function create(html = '<h1>v1</h1>'): Promise<ArtifactManifest> {
  const created = await createArtifact(store, { title: 'Open issues', html, tools: [listNotes] })
  if (!created.ok) throw new Error(`create failed: ${JSON.stringify(created.error)}`)
  return created.value
}

function crashOnRename(callNumber: number): void {
  let calls = 0
  vi.mocked(rename).mockImplementation(async (...args) => {
    calls += 1
    if (calls === callNumber) throw new Error('simulated crash')
    return realRename(...args)
  })
}

function manifestPath(manifest: ArtifactManifest): string {
  return join(store.userDataDir, 'artifacts', manifest.id, 'manifest.json')
}

describe('createArtifact', () => {
  it('stores an artifact that list and read return unchanged', async () => {
    const manifest = await create('<h1>dashboard</h1>')

    expect(manifest).toMatchObject({ title: 'Open issues', tools: [listNotes] })
    expect(manifest.createdAt).toBe(manifest.updatedAt)
    expect(await listArtifacts(store)).toEqual([{ ok: true, value: manifest }])
    expect(await readArtifact(store, manifest.id)).toEqual({
      ok: true,
      value: { manifest, html: '<h1>dashboard</h1>' }
    })
  })

  it.each<[string, ToolRef[]]>([
    ['a tool declared twice', [listNotes, { ...listNotes }]],
    ['a tool without a connector', [{ connector: '', tool: 'list_notes' }]]
  ])('returns a validation error and stores nothing for %s', async (_, tools) => {
    const created = await createArtifact(store, { title: 'Bad', html: '', tools })

    expect(created).toMatchObject({ ok: false, error: { kind: 'invalid-manifest' } })
    expect(await listArtifacts(store)).toEqual([])
  })

  it('lists nothing when the create fails before its manifest rename', async () => {
    crashOnRename(2)

    await expect(
      createArtifact(store, { title: 'Open issues', html: '<h1>v1</h1>', tools: [listNotes] })
    ).rejects.toThrow('simulated crash')

    expect(await listArtifacts(store)).toEqual([])
  })
})

describe('updateArtifact', () => {
  it('changes updatedAt and keeps createdAt', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    const manifest = await create()
    vi.setSystemTime(new Date('2026-01-02T00:00:00.000Z'))

    const updated = await updateArtifact(store, manifest.id, { title: 'Renamed', html: '<h1>v2</h1>' })

    const expected = { ...manifest, title: 'Renamed', updatedAt: '2026-01-02T00:00:00.000Z' }
    expect(manifest.createdAt).toBe('2026-01-01T00:00:00.000Z')
    expect(updated).toEqual({ ok: true, value: expected })
    expect(await readArtifact(store, manifest.id)).toEqual({
      ok: true,
      value: { manifest: expected, html: '<h1>v2</h1>' }
    })
  })

  it('returns the old version when the update fails before any rename', async () => {
    const manifest = await create('<h1>v1</h1>')
    crashOnRename(1)

    await expect(
      updateArtifact(store, manifest.id, { title: 'v2', html: '<h1>v2</h1>' })
    ).rejects.toThrow('simulated crash')

    expect(await readArtifact(store, manifest.id)).toEqual({
      ok: true,
      value: { manifest, html: '<h1>v1</h1>' }
    })
  })

  it('returns the old version when the manifest rename fails, and a retry completes the update', async () => {
    const manifest = await create('<h1>v1</h1>')
    crashOnRename(2)

    await expect(
      updateArtifact(store, manifest.id, { title: 'v2', html: '<h1>v2</h1>' })
    ).rejects.toThrow('simulated crash')
    expect(await readArtifact(store, manifest.id)).toEqual({
      ok: true,
      value: { manifest, html: '<h1>v1</h1>' }
    })

    const updated = await updateArtifact(store, manifest.id, { title: 'v2', html: '<h1>v2</h1>' })
    if (!updated.ok) throw new Error(`update failed: ${JSON.stringify(updated.error)}`)
    expect(updated.value.title).toBe('v2')
    expect(await readArtifact(store, manifest.id)).toEqual({
      ok: true,
      value: { manifest: updated.value, html: '<h1>v2</h1>' }
    })
  })

  it('returns not-found for an artifact that does not exist', async () => {
    const manifest = await create()
    await rm(join(store.userDataDir, 'artifacts', manifest.id), { recursive: true })

    const notFound = { ok: false, error: { kind: 'not-found', id: manifest.id } }
    expect(await updateArtifact(store, manifest.id, { title: 'v2' })).toEqual(notFound)
    expect(await readArtifact(store, manifest.id)).toEqual(notFound)
    expect(await listArtifacts(store)).toEqual([])
  })
})

describe('reading a stored manifest', () => {
  const omit = (field: string) => (raw: Record<string, unknown>) => {
    delete raw[field]
  }
  const omitFromTool = (field: string) => (raw: Record<string, unknown>) => {
    const [ref] = raw.tools as Record<string, unknown>[]
    delete ref[field]
  }

  it.each<[string, (raw: Record<string, unknown>) => void]>([
    ['id is missing', omit('id')],
    ['title is missing', omit('title')],
    ['createdAt is missing', omit('createdAt')],
    ['updatedAt is missing', omit('updatedAt')],
    ['tools is missing', omit('tools')],
    ['a declared tool has no connector', omitFromTool('connector')],
    ['a declared tool has no tool name', omitFromTool('tool')],
    [
      'a tool is declared twice',
      (raw) => {
        raw.tools = [listNotes, listNotes]
      }
    ],
    [
      'id does not match its directory',
      (raw) => {
        raw.id = '00000000-0000-4000-8000-000000000000'
      }
    ]
  ])('returns a validation error when %s', async (_, corrupt) => {
    const manifest = await create()
    const raw = JSON.parse(await readFile(manifestPath(manifest), 'utf8')) as Record<string, unknown>
    corrupt(raw)
    await writeFile(manifestPath(manifest), JSON.stringify(raw))

    const expected = { ok: false, error: { kind: 'invalid-manifest', id: manifest.id } }
    expect(await readArtifact(store, manifest.id)).toMatchObject(expected)
    expect(await listArtifacts(store)).toMatchObject([expected])
  })

  it('returns a validation error when the manifest is not JSON', async () => {
    const manifest = await create()
    await writeFile(manifestPath(manifest), '{ not json')

    expect(await readArtifact(store, manifest.id)).toMatchObject({
      ok: false,
      error: { kind: 'invalid-manifest', id: manifest.id }
    })
  })
})

const URL_A = 'http://127.0.0.1:1111/mcp'
const approvedListNotes = { ...listNotes, url: URL_A }
const approvedCreateNote = { ...createNote, url: URL_A }

describe('approval', () => {
  it('starts with no approval', async () => {
    const manifest = await create()

    expect(await readApprovedTools(store, manifest.id)).toBeUndefined()
  })

  it('stores the approved tools with the server that each one is on', async () => {
    const manifest = await create()

    expect(await writeApprovedTools(store, manifest.id, [approvedListNotes])).toEqual({ ok: true, value: [approvedListNotes] })
    expect(await readApprovedTools(store, manifest.id)).toEqual([approvedListNotes])
  })

  it('keeps only tools that the manifest declares, once each', async () => {
    const manifest = await create()

    await writeApprovedTools(store, manifest.id, [approvedListNotes, approvedCreateNote, approvedListNotes])

    expect(await readApprovedTools(store, manifest.id)).toEqual([approvedListNotes])
  })

  it('does not let an update or a create write the approval record', async () => {
    const manifest = await create()
    const updated = await updateArtifact(store, manifest.id, { tools: [listNotes, createNote], html: '<p>x</p>', title: 'x' })
    if (!updated.ok) throw new Error('update failed')

    expect(await readApprovedTools(store, manifest.id)).toBeUndefined()
  })

  it('treats a corrupt approval record, and one from before approvals named a server, as no approval', async () => {
    const manifest = await create()
    const approvalPath = join(store.userDataDir, 'artifacts', manifest.id, 'approval.json')
    await writeApprovedTools(store, manifest.id, [approvedListNotes])

    await writeFile(approvalPath, '{ not json')
    expect(await readApprovedTools(store, manifest.id)).toBeUndefined()

    await writeFile(approvalPath, JSON.stringify({ tools: [listNotes], approvedAt: new Date().toISOString() }))
    expect(await readApprovedTools(store, manifest.id)).toBeUndefined()
  })

  it('returns not-found when it approves an artifact that does not exist', async () => {
    const manifest = await create()
    await rm(join(store.userDataDir, 'artifacts', manifest.id), { recursive: true })

    expect(await writeApprovedTools(store, manifest.id, [approvedListNotes])).toEqual({ ok: false, error: { kind: 'not-found', id: manifest.id } })
  })
})

describe('listArtifacts', () => {
  it('reports an artifact that lost its page as damaged, so the user can delete it', async () => {
    const manifest = await create()
    await rm(join(store.userDataDir, 'artifacts', manifest.id, 'index.html'))

    expect(await listArtifacts(store)).toMatchObject([{ ok: false, error: { kind: 'invalid-manifest', id: manifest.id } }])
  })
})

describe('isDeclared', () => {
  it('matches a tool by connector and name together', async () => {
    const manifest = await create()

    expect(isDeclared(manifest, listNotes)).toBe(true)
    expect(isDeclared(manifest, createNote)).toBe(false)
    expect(isDeclared(manifest, { connector: 'other', tool: 'list_notes' })).toBe(false)
  })
})

describe('ids that are not artifact ids', () => {
  // No id here climbs more than four levels, so every path stays in the sandbox.
  it.each(['..', '../..', '../../..', '../../../..', '.', 'manifest.json', ''])('reads, approves and deletes nothing for %j', async (id) => {
    const manifest = await create()

    expect(await readArtifact(store, id)).toMatchObject({ ok: false, error: { kind: 'not-found' } })
    expect(await writeApprovedTools(store, id, [approvedListNotes])).toMatchObject({ ok: false, error: { kind: 'not-found' } })
    expect(await readApprovedTools(store, id)).toBeUndefined()
    await deleteArtifact(store, id)

    expect(await readArtifact(store, manifest.id)).toMatchObject({ ok: true })
    expect(await readFile(outside, 'utf8')).toBe('not an artifact')
  })

  it('does not treat a folder with another name as an artifact, even with valid files in it', async () => {
    const manifest = await create()
    const artifacts = join(store.userDataDir, 'artifacts')
    await cp(join(artifacts, manifest.id), join(artifacts, 'not-a-uuid'), { recursive: true })

    expect(await readArtifact(store, 'not-a-uuid')).toMatchObject({ ok: false, error: { kind: 'not-found' } })
    await deleteArtifact(store, 'not-a-uuid')

    expect(await readFile(join(artifacts, 'not-a-uuid', 'manifest.json'), 'utf8')).toContain(manifest.id)
  })

  // This check only names paths. It deletes nothing, so it is safe to break.
  it('accepts a path only when it is a direct child of the folder', () => {
    const root = join(sandbox, 'root')
    expect(directChild(root, 'child')).toBe(join(root, 'child'))
    for (const name of ['..', '../..', '../sibling', '.', '', 'a/b', 'a/..', '/etc', `${root}/../x`]) {
      expect(directChild(root, name), name).toBeUndefined()
    }
  })

  it('deletes an artifact and its approval', async () => {
    const manifest = await create()
    await writeApprovedTools(store, manifest.id, [approvedListNotes])

    await deleteArtifact(store, manifest.id)

    expect(await listArtifacts(store)).toEqual([])
    expect(await readApprovedTools(store, manifest.id)).toBeUndefined()
  })
})
