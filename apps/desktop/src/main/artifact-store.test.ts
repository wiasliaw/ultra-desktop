import { mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UiSpec } from '../shared/artifact-ui'
import {
  approveDeclaredTools,
  createArtifact,
  deleteArtifact,
  isDeclared,
  listArtifacts,
  readApprovedTools,
  readArtifact,
  unapprovedTools,
  updateArtifact,
  type ArtifactManifest,
  type ArtifactStore,
  type ToolRef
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

beforeEach(async () => {
  store = { userDataDir: await mkdtemp(join(tmpdir(), 'artifact-store-')) }
})

afterEach(async () => {
  vi.useRealTimers()
  vi.mocked(rename).mockReset()
  await rm(store.userDataDir, { recursive: true, force: true })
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

describe('declarative artifacts', () => {
  const ui: UiSpec = { data: [], view: [{ type: 'heading', text: 'Notes' }] }
  const bodyFiles = async (id: string) => (await readdir(join(store.userDataDir, 'artifacts', id))).filter((name) => name !== 'manifest.json')

  it('stores the spec beside the manifest and reads it back', async () => {
    const created = await createArtifact(store, { title: 'Notes', ui, tools: [listNotes] })
    if (!created.ok) throw new Error('create failed')

    expect(created.value.kind).toBe('declarative')
    expect(await bodyFiles(created.value.id)).toEqual(['ui.json'])
    expect(await readArtifact(store, created.value.id)).toEqual({ ok: true, value: { manifest: created.value, ui } })
  })

  it('changes the kind when an update brings the other content, and keeps one content file', async () => {
    const manifest = await create()

    const declarative = await updateArtifact(store, manifest.id, { ui })
    expect(declarative).toMatchObject({ ok: true, value: { kind: 'declarative' } })
    expect(await bodyFiles(manifest.id)).toEqual(['ui.json'])

    await updateArtifact(store, manifest.id, { html: '<h1>v2</h1>' })
    expect(await bodyFiles(manifest.id)).toEqual(['index.html'])
    expect(await readArtifact(store, manifest.id)).toMatchObject({ ok: true, value: { html: '<h1>v2</h1>' } })
  })

  it.each(['{ not json', '{"view":[{"type":"script"}]}'])('does not open a stored spec that is not valid: %s', async (text) => {
    const created = await createArtifact(store, { title: 'Notes', ui, tools: [] })
    if (!created.ok) throw new Error('create failed')
    await writeFile(join(store.userDataDir, 'artifacts', created.value.id, 'ui.json'), text)

    expect(await readArtifact(store, created.value.id)).toMatchObject({ ok: false, error: { kind: 'invalid-manifest' } })
  })
})

describe('approval', () => {
  it('starts with every declared tool unapproved', async () => {
    const manifest = await create()

    expect(await readApprovedTools(store, manifest.id)).toEqual([])
    expect(unapprovedTools(manifest, [])).toEqual([listNotes])
  })

  it('approves the declared tools, and the approval survives an update that declares no new tool', async () => {
    const manifest = await create()

    expect(await approveDeclaredTools(store, manifest.id)).toEqual({ ok: true, value: [listNotes] })
    const updated = await updateArtifact(store, manifest.id, { html: '<h1>v2</h1>' })
    if (!updated.ok) throw new Error('update failed')

    expect(unapprovedTools(updated.value, await readApprovedTools(store, manifest.id))).toEqual([])
  })

  it('asks again only for the tools that an update adds', async () => {
    const manifest = await create()
    await approveDeclaredTools(store, manifest.id)

    const updated = await updateArtifact(store, manifest.id, { tools: [listNotes, createNote] })
    if (!updated.ok) throw new Error('update failed')

    expect(unapprovedTools(updated.value, await readApprovedTools(store, manifest.id))).toEqual([createNote])
  })

  it('does not let an update or a create write the approval record', async () => {
    const manifest = await create()
    const updated = await updateArtifact(store, manifest.id, { tools: [listNotes, createNote], html: '<p>x</p>', title: 'x' })
    if (!updated.ok) throw new Error('update failed')

    expect(await readApprovedTools(store, manifest.id)).toEqual([])
  })

  it('treats a corrupt approval record as no approval', async () => {
    const manifest = await create()
    await approveDeclaredTools(store, manifest.id)
    await writeFile(join(store.userDataDir, 'artifacts', manifest.id, 'approval.json'), '{ not json')

    expect(await readApprovedTools(store, manifest.id)).toEqual([])
  })

  it('returns not-found when it approves an artifact that does not exist', async () => {
    const manifest = await create()
    await rm(join(store.userDataDir, 'artifacts', manifest.id), { recursive: true })

    expect(await approveDeclaredTools(store, manifest.id)).toEqual({ ok: false, error: { kind: 'not-found', id: manifest.id } })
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
  it.each(['..', '../..', 'manifest.json', ''])('reads, approves and deletes nothing for %j', async (id) => {
    const manifest = await create()

    expect(await readArtifact(store, id)).toMatchObject({ ok: false, error: { kind: 'not-found' } })
    expect(await approveDeclaredTools(store, id)).toMatchObject({ ok: false, error: { kind: 'not-found' } })
    await deleteArtifact(store, id)

    expect(await readArtifact(store, manifest.id)).toMatchObject({ ok: true })
  })

  it('deletes an artifact and its approval', async () => {
    const manifest = await create()
    await approveDeclaredTools(store, manifest.id)

    await deleteArtifact(store, manifest.id)

    expect(await listArtifacts(store)).toEqual([])
    expect(await readApprovedTools(store, manifest.id)).toEqual([])
  })
})
