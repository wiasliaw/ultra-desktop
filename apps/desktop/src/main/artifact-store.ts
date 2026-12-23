import { randomUUID } from 'node:crypto'
import { access, link, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { z } from 'zod'

const ToolRefSchema = z.object({
  connector: z.string().min(1),
  tool: z.string().min(1)
})

// An approval names the server that the user saw, not only the connector id:
// another server can get the same id after the user removes the first one.
const ApprovedToolSchema = ToolRefSchema.extend({ url: z.string().min(1) })

const ApprovalSchema = z.object({
  tools: z.array(ApprovedToolSchema),
  approvedAt: z.iso.datetime({ offset: true })
})

const ArtifactManifestSchema = z.object({
  id: z.uuid().brand<'ArtifactId'>(),
  title: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  tools: z.array(ToolRefSchema)
})

export type ArtifactManifest = z.infer<typeof ArtifactManifestSchema>
export type ArtifactId = ArtifactManifest['id']
export type ToolRef = z.infer<typeof ToolRefSchema>
export type ApprovedTool = z.infer<typeof ApprovedToolSchema>

export type ArtifactStore = { userDataDir: string }

export type Artifact = { manifest: ArtifactManifest; html: string }

export type ArtifactError =
  | { kind: 'not-found'; id: string }
  | { kind: 'invalid-manifest'; id: string; issues: string[] }

export type Result<T> = { ok: true; value: T } | { ok: false; error: ArtifactError }

export type ArtifactContent = { title: string; html: string; tools: ToolRef[] }

const MANIFEST_FILE = 'manifest.json'
const HTML_FILE = 'index.html'
const APPROVAL_FILE = 'approval.json'

export async function createArtifact(
  store: ArtifactStore,
  content: ArtifactContent
): Promise<Result<ArtifactManifest>> {
  const id = randomUUID()
  const now = new Date().toISOString()
  const manifest = parseManifest(id, {
    id,
    title: content.title,
    createdAt: now,
    updatedAt: now,
    tools: content.tools
  })
  if (!manifest.ok) return manifest
  await writeArtifact(store, manifest.value, content.html)
  return manifest
}

export async function updateArtifact(
  store: ArtifactStore,
  id: string,
  changes: Partial<ArtifactContent>
): Promise<Result<ArtifactManifest>> {
  const current = await readManifest(store, id)
  if (!current.ok) return current
  const manifest = parseManifest(id, {
    ...current.value,
    title: changes.title ?? current.value.title,
    tools: changes.tools ?? current.value.tools,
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
    entries.filter((entry) => entry.isDirectory()).map(async (entry) => {
      const manifest = await readManifest(store, entry.name)
      const dir = artifactDir(store, entry.name)
      if (!manifest.ok || dir === undefined || (await fileExists(join(dir, HTML_FILE)))) return manifest
      return invalidManifest(entry.name, [`${HTML_FILE} is missing`])
    })
  )
  return manifests.filter((manifest) => manifest.ok || manifest.error.kind !== 'not-found')
}

export async function readArtifact(store: ArtifactStore, id: string): Promise<Result<Artifact>> {
  const manifest = await readManifest(store, id)
  if (!manifest.ok) return manifest
  const dir = artifactDir(store, id)
  const html = dir === undefined ? undefined : await readTextFile(join(dir, HTML_FILE))
  if (html === undefined) return { ok: false, error: { kind: 'not-found', id } }
  return { ok: true, value: { manifest: manifest.value, html } }
}

export function toolKey(ref: ToolRef): string {
  return `${ref.connector}\n${ref.tool}`
}

export function isDeclared(manifest: ArtifactManifest, ref: ToolRef): boolean {
  return manifest.tools.some((declared) => toolKey(declared) === toolKey(ref))
}

/** The tools that the user approved for an artifact, or undefined when the user never approved it. */
export async function readApprovedTools(store: ArtifactStore, id: string): Promise<ApprovedTool[] | undefined> {
  const dir = artifactDir(store, id)
  if (dir === undefined) return undefined
  const text = await readTextFile(join(dir, APPROVAL_FILE))
  if (text === undefined) return undefined
  try {
    return ApprovalSchema.parse(JSON.parse(text)).tools
  } catch {
    return undefined
  }
}

/**
 * Replaces the approved tools of an artifact. Only tools that the stored
 * manifest declares are kept, so an approval never names a tool that the
 * artifact did not ask for.
 */
export async function writeApprovedTools(store: ArtifactStore, id: string, tools: readonly ApprovedTool[]): Promise<Result<ApprovedTool[]>> {
  const manifest = await readManifest(store, id)
  if (!manifest.ok) return manifest
  const dir = artifactDir(store, id)
  if (dir === undefined) return { ok: false, error: { kind: 'not-found', id } }
  const seen = new Set<string>()
  const kept = tools.filter((entry) => {
    const key = `${toolKey(entry)}\n${entry.url}`
    // One entry that the reader would refuse makes the whole record unreadable.
    if (!ApprovedToolSchema.safeParse(entry).success) return false
    if (seen.has(key) || !isDeclared(manifest.value, entry)) return false
    seen.add(key)
    return true
  })
  const tempPath = join(dir, `${APPROVAL_FILE}.${randomUUID()}.tmp`)
  await writeFile(tempPath, `${JSON.stringify({ tools: kept, approvedAt: new Date().toISOString() }, null, 2)}\n`, { flush: true })
  await rename(tempPath, join(dir, APPROVAL_FILE))
  return { ok: true, value: kept }
}

// An id names a directory, so anything that is not a UUID never reaches the
// file system.
function isArtifactId(id: string): boolean {
  return z.uuid().safeParse(id).success
}

/** The path of `name` inside `root`, or undefined when that path is not a direct child of `root`. */
export function directChild(root: string, name: string): string | undefined {
  const parent = resolve(root)
  const child = resolve(parent, name)
  return dirname(child) === parent && basename(child) === name ? child : undefined
}

/**
 * The folder of one artifact, or undefined when the id cannot name one. Two
 * checks that do not depend on each other: the id is a UUID, and the folder is
 * a direct child of the artifacts folder. Every path that holds an id comes
 * from here, so a mistake in one check cannot send a read, a write or a
 * delete to another place on the disk.
 */
function artifactDir(store: ArtifactStore, id: string): string | undefined {
  return isArtifactId(id) ? directChild(artifactsDir(store), id) : undefined
}

export async function deleteArtifact(store: ArtifactStore, id: string): Promise<void> {
  const dir = artifactDir(store, id)
  if (dir === undefined) return
  await rm(dir, { recursive: true, force: true })
}

async function readManifest(store: ArtifactStore, id: string): Promise<Result<ArtifactManifest>> {
  const dir = artifactDir(store, id)
  const text = dir === undefined ? undefined : await readTextFile(join(dir, MANIFEST_FILE))
  if (text === undefined) return { ok: false, error: { kind: 'not-found', id } }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return invalidManifest(id, [`${MANIFEST_FILE} is not valid JSON`])
  }
  return parseManifest(id, raw)
}

function parseManifest(id: string, raw: unknown): Result<ArtifactManifest> {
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
  const seen = new Set<string>()
  manifest.tools.forEach((ref, index) => {
    const key = toolKey(ref)
    if (seen.has(key)) issues.push(`tools.${index}: ${ref.connector}/${ref.tool} is a duplicate`)
    seen.add(key)
  })
  if (issues.length > 0) return invalidManifest(id, issues)
  return { ok: true, value: manifest }
}

async function writeArtifact(
  store: ArtifactStore,
  manifest: ArtifactManifest,
  html: string | undefined
): Promise<void> {
  const dir = artifactDir(store, manifest.id)
  if (dir === undefined) throw new Error(`"${manifest.id}" is not an artifact id`)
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

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch (error) {
    if (isMissingFile(error)) return false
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
