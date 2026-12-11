import { randomUUID } from 'node:crypto'
import { link, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

const DataSourceSchema = z.object({
  key: z.string().min(1),
  connector: z.literal('linear'),
  tool: z.string(),
  args: z.record(z.string(), z.unknown())
})

const ArtifactManifestSchema = z.object({
  id: z.uuid().brand<'ArtifactId'>(),
  title: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  dataSources: z.array(DataSourceSchema)
})

export type ArtifactManifest = z.infer<typeof ArtifactManifestSchema>
export type ArtifactId = ArtifactManifest['id']
export type DataSource = z.infer<typeof DataSourceSchema>

export type ArtifactStore = {
  userDataDir: string
  isAllowedReadTool: (connector: DataSource['connector'], tool: string) => boolean
}

export type Artifact = { manifest: ArtifactManifest; html: string }

export type ArtifactError =
  | { kind: 'not-found'; id: string }
  | { kind: 'invalid-manifest'; id: string; issues: string[] }

export type Result<T> = { ok: true; value: T } | { ok: false; error: ArtifactError }

type ArtifactContent = { title: string; html: string; dataSources: DataSource[] }

const MANIFEST_FILE = 'manifest.json'
const HTML_FILE = 'index.html'

export async function createArtifact(
  store: ArtifactStore,
  content: ArtifactContent
): Promise<Result<ArtifactManifest>> {
  const id = randomUUID()
  const now = new Date().toISOString()
  const manifest = parseManifest(store, id, {
    id,
    title: content.title,
    createdAt: now,
    updatedAt: now,
    dataSources: content.dataSources
  })
  if (!manifest.ok) return manifest
  await writeArtifact(store, manifest.value, content.html)
  return manifest
}

export async function updateArtifact(
  store: ArtifactStore,
  id: ArtifactId,
  changes: Partial<ArtifactContent>
): Promise<Result<ArtifactManifest>> {
  const current = await readManifest(store, id)
  if (!current.ok) return current
  const manifest = parseManifest(store, id, {
    ...current.value,
    title: changes.title ?? current.value.title,
    dataSources: changes.dataSources ?? current.value.dataSources,
    updatedAt: new Date().toISOString()
  })
  if (!manifest.ok) return manifest
  await writeArtifact(store, manifest.value, changes.html)
  return manifest
}

export async function listArtifacts(store: ArtifactStore): Promise<Result<ArtifactManifest>[]> {
  const entries = await readdir(artifactsDir(store), { withFileTypes: true }).catch(
    (error: unknown) => {
      if (isMissingFile(error)) return []
      throw error
    }
  )
  const manifests = await Promise.all(
    entries.filter((entry) => entry.isDirectory()).map((entry) => readManifest(store, entry.name))
  )
  return manifests.filter((manifest) => manifest.ok || manifest.error.kind !== 'not-found')
}

export async function readArtifact(store: ArtifactStore, id: ArtifactId): Promise<Result<Artifact>> {
  const manifest = await readManifest(store, id)
  if (!manifest.ok) return manifest
  const html = await readTextFile(join(artifactsDir(store), id, HTML_FILE))
  if (html === undefined) return { ok: false, error: { kind: 'not-found', id } }
  return { ok: true, value: { manifest: manifest.value, html } }
}

async function readManifest(store: ArtifactStore, id: string): Promise<Result<ArtifactManifest>> {
  const text = await readTextFile(join(artifactsDir(store), id, MANIFEST_FILE))
  if (text === undefined) return { ok: false, error: { kind: 'not-found', id } }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return invalidManifest(id, [`${MANIFEST_FILE} is not valid JSON`])
  }
  return parseManifest(store, id, raw)
}

function parseManifest(store: ArtifactStore, id: string, raw: unknown): Result<ArtifactManifest> {
  const parsed = ArtifactManifestSchema.safeParse(raw)
  if (!parsed.success) {
    return invalidManifest(
      id,
      parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    )
  }
  const manifest = parsed.data
  const issues: string[] = []
  if (manifest.id !== id) issues.push(`id: ${manifest.id} does not match the artifact directory`)
  const keys = new Set<string>()
  manifest.dataSources.forEach((source, index) => {
    if (!store.isAllowedReadTool(source.connector, source.tool)) {
      issues.push(`dataSources.${index}.tool: ${source.tool} is not an allowed read tool`)
    }
    if (keys.has(source.key)) issues.push(`dataSources.${index}.key: ${source.key} is a duplicate`)
    keys.add(source.key)
  })
  if (issues.length > 0) return invalidManifest(id, issues)
  return { ok: true, value: manifest }
}

async function writeArtifact(
  store: ArtifactStore,
  manifest: ArtifactManifest,
  html: string | undefined
): Promise<void> {
  const dir = join(artifactsDir(store), manifest.id)
  await mkdir(dir, { recursive: true })
  const files = [
    ...(html === undefined ? [] : [{ name: HTML_FILE, data: html }]),
    { name: MANIFEST_FILE, data: `${JSON.stringify(manifest, null, 2)}\n` }
  ].map(({ name, data }) => ({
    path: join(dir, name),
    tempPath: join(dir, `${name}.${randomUUID()}.tmp`),
    data
  }))
  const htmlPath = join(dir, HTML_FILE)
  const backupPath = join(dir, `${HTML_FILE}.${randomUUID()}.tmp`)
  const hasBackup = html !== undefined && (await linkIfExists(htmlPath, backupPath))
  let renamed = 0
  try {
    for (const file of files) await writeFile(file.tempPath, file.data, { flush: true })
    for (const file of files) {
      await rename(file.tempPath, file.path)
      renamed += 1
    }
  } catch (error) {
    if (hasBackup && renamed > 0) await rename(backupPath, htmlPath)
    await Promise.all(files.map((file) => rm(file.tempPath, { force: true })))
    throw error
  } finally {
    await rm(backupPath, { force: true })
  }
}

async function linkIfExists(path: string, linkPath: string): Promise<boolean> {
  try {
    await link(path, linkPath)
    return true
  } catch (error) {
    if (isMissingFile(error)) return false
    throw error
  }
}

async function readTextFile(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (isMissingFile(error)) return undefined
    throw error
  }
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

function invalidManifest(id: string, issues: string[]): Result<never> {
  return { ok: false, error: { kind: 'invalid-manifest', id, issues } }
}

function artifactsDir(store: ArtifactStore): string {
  return join(store.userDataDir, 'artifacts')
}
