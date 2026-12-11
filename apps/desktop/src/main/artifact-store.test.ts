import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createArtifact,
  listArtifacts,
  readArtifact,
  updateArtifact,
  type ArtifactManifest,
  type ArtifactStore,
  type DataSource
} from './artifact-store'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, rename: vi.fn(actual.rename) }
})

const { rename: realRename } =
  await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')

const READ_TOOLS = ['list_issues', 'get_issue']

const issues: DataSource = {
  key: 'openIssues',
  connector: 'linear',
  tool: 'list_issues',
  args: { state: 'open' }
}

let store: ArtifactStore

beforeEach(async () => {
  store = {
    userDataDir: await mkdtemp(join(tmpdir(), 'artifact-store-')),
    isAllowedReadTool: (_, tool) => READ_TOOLS.includes(tool)
  }
})

afterEach(async () => {
  vi.useRealTimers()
  vi.mocked(rename).mockReset()
  await rm(store.userDataDir, { recursive: true, force: true })
})

async function create(html = '<h1>v1</h1>'): Promise<ArtifactManifest> {
  const created = await createArtifact(store, { title: 'Open issues', html, dataSources: [issues] })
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

    expect(manifest).toMatchObject({ title: 'Open issues', dataSources: [issues] })
    expect(manifest.createdAt).toBe(manifest.updatedAt)
    expect(await listArtifacts(store)).toEqual([{ ok: true, value: manifest }])
    expect(await readArtifact(store, manifest.id)).toEqual({
      ok: true,
      value: { manifest, html: '<h1>dashboard</h1>' }
    })
  })

  it.each<[string, DataSource[]]>([
    ['a tool that is not an allowed read tool', [{ ...issues, tool: 'save_issue' }]],
    ['two data sources with one key', [issues, { ...issues, tool: 'get_issue' }]]
  ])('returns a validation error and stores nothing for %s', async (_, dataSources) => {
    const created = await createArtifact(store, { title: 'Bad', html: '', dataSources })

    expect(created).toMatchObject({ ok: false, error: { kind: 'invalid-manifest' } })
    expect(await listArtifacts(store)).toEqual([])
  })

  it('lists nothing when the create fails before its manifest rename', async () => {
    crashOnRename(2)

    await expect(
      createArtifact(store, { title: 'Open issues', html: '<h1>v1</h1>', dataSources: [issues] })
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
  const omitFromSource = (field: string) => (raw: Record<string, unknown>) => {
    const [source] = raw.dataSources as Record<string, unknown>[]
    delete source[field]
  }
  const setSource = (field: string, value: unknown) => (raw: Record<string, unknown>) => {
    const [source] = raw.dataSources as Record<string, unknown>[]
    source[field] = value
  }

  it.each<[string, (raw: Record<string, unknown>) => void]>([
    ['id is missing', omit('id')],
    ['title is missing', omit('title')],
    ['createdAt is missing', omit('createdAt')],
    ['updatedAt is missing', omit('updatedAt')],
    ['dataSources is missing', omit('dataSources')],
    ['a data source has no key', omitFromSource('key')],
    ['a data source has no connector', omitFromSource('connector')],
    ['a data source has no tool', omitFromSource('tool')],
    ['a data source has no args', omitFromSource('args')],
    ['connector is not linear', setSource('connector', 'github')],
    ['tool does not pass isAllowedReadTool', setSource('tool', 'save_issue')],
    [
      'two data sources share a key',
      (raw) => {
        raw.dataSources = [issues, { ...issues, tool: 'get_issue' }]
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
