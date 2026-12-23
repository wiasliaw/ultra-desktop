import { randomUUID } from 'node:crypto'
import { link, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { UiSpecSchema, type UiSpec } from '../shared/artifact-ui'

const ToolRefSchema = z.object({
  connector: z.string().min(1),
  tool: z.string().min(1)
})

const ApprovalSchema = z.object({
  tools: z.array(ToolRefSchema),
  approvedAt: z.iso.datetime({ offset: true })
})

const ArtifactManifestSchema = z.object({
  id: z.uuid().brand<'ArtifactId'>(),
  title: z.string(),
  kind: z.enum(['html', 'declarative']),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  tools: z.array(ToolRefSchema)
})

export type ArtifactManifest = z.infer<typeof ArtifactManifestSchema>
export type ArtifactId = ArtifactManifest['id']
export type ToolRef = z.infer<typeof ToolRefSchema>

export type ArtifactStore = { userDataDir: string }

/** What an artifact shows: a page that the agent wrote, or a spec that the app draws. */
export type ArtifactBody = { html: string } | { ui: UiSpec }

export type Artifact = { manifest: ArtifactManifest } & ArtifactBody

export type ArtifactError =
  | { kind: 'not-found'; id: string }
  | { kind: 'invalid-manifest'; id: string; issues: string[] }

export type Result<T> = { ok: true; value: T } | { ok: false; error: ArtifactError }

export type ArtifactContent = { title: string; tools: ToolRef[] } & ArtifactBody
export type ArtifactChanges = { title?: string; tools?: ToolRef[]; html?: string; ui?: UiSpec }

const MANIFEST_FILE = 'manifest.json'
const BODY_FILES = { html: 'index.html', declarative: 'ui.json' } as const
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
    kind: 'ui' in content ? 'declarative' : 'html',
    createdAt: now,
    updatedAt: now,
    tools: content.tools
  })
  if (!manifest.ok) return manifest
  await writeArtifact(store, manifest.value, serializeBody(content))
  return manifest
}

export async function updateArtifact(
  store: ArtifactStore,
  id: string,
  changes: ArtifactChanges
): Promise<Result<ArtifactManifest>> {
  const current = await readManifest(store, id)
  if (!current.ok) return current
  const manifest = parseManifest(id, {
    ...current.value,
    title: changes.title ?? current.value.title,
    kind: changes.ui ? 'declarative' : changes.html !== undefined ? 'html' : current.value.kind,
    tools: changes.tools ?? current.value.tools,
    updatedAt: new Date().toISOString()
  })
  if (!manifest.ok) return manifest
  await writeArtifact(store, manifest.value, serializeBody(changes))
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

export async function readArtifact(store: ArtifactStore, id: string): Promise<Result<Artifact>> {
  const manifest = await readManifest(store, id)
  if (!manifest.ok) return manifest
  const { kind } = manifest.value
  const body = await readTextFile(join(artifactsDir(store), id, BODY_FILES[kind]))
  if (body === undefined) return { ok: false, error: { kind: 'not-found', id } }
  if (kind === 'html') return { ok: true, value: { manifest: manifest.value, html: body } }
  const ui = parseUi(body)
  if (!ui.success) return invalidManifest(id, [`${BODY_FILES.declarative} is not a valid spec`])
  return { ok: true, value: { manifest: manifest.value, ui: ui.data } }
}

function parseUi(text: string) {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    raw = undefined
  }
  return UiSpecSchema.safeParse(raw)
}

function serializeBody({ html, ui }: { html?: string; ui?: UiSpec }): string | undefined {
  return ui ? `${JSON.stringify(ui, null, 2)}\n` : html
}

export function toolKey(ref: ToolRef): string {
  return `${ref.connector}\n${ref.tool}`
}

export function isDeclared(manifest: ArtifactManifest, ref: ToolRef): boolean {
  return manifest.tools.some((declared) => toolKey(declared) === toolKey(ref))
}

export async function readApprovedTools(store: ArtifactStore, id: string): Promise<ToolRef[]> {
  if (!isArtifactId(id)) return []
  const text = await readTextFile(join(artifactsDir(store), id, APPROVAL_FILE))
  if (text === undefined) return []
  try {
    return ApprovalSchema.parse(JSON.parse(text)).tools
  } catch {
    return []
  }
}

export function unapprovedTools(manifest: ArtifactManifest, approved: readonly ToolRef[]): ToolRef[] {
  const keys = new Set(approved.map(toolKey))
  return manifest.tools.filter((ref) => !keys.has(toolKey(ref)))
}

export async function approveDeclaredTools(store: ArtifactStore, id: string): Promise<Result<ToolRef[]>> {
  const manifest = await readManifest(store, id)
  if (!manifest.ok) return manifest
  const approved = await readApprovedTools(store, id)
  const tools = [...approved, ...unapprovedTools(manifest.value, approved)]
  const dir = join(artifactsDir(store), id)
  const tempPath = join(dir, `${APPROVAL_FILE}.${randomUUID()}.tmp`)
  await writeFile(tempPath, `${JSON.stringify({ tools, approvedAt: new Date().toISOString() }, null, 2)}\n`, { flush: true })
  await rename(tempPath, join(dir, APPROVAL_FILE))
  return { ok: true, value: tools }
}

// An id names a directory, so anything that is not a UUID never reaches the
// file system.
function isArtifactId(id: string): boolean {
  return z.uuid().safeParse(id).success
}

export async function deleteArtifact(store: ArtifactStore, id: string): Promise<void> {
  if (!isArtifactId(id)) return
  await rm(join(artifactsDir(store), id), { recursive: true, force: true })
}

async function readManifest(store: ArtifactStore, id: string): Promise<Result<ArtifactManifest>> {
  if (!isArtifactId(id)) return { ok: false, error: { kind: 'not-found', id } }
  const text = await readTextFile(join(artifactsDir(store), id, MANIFEST_FILE))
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
  body: string | undefined
): Promise<void> {
  const dir = join(artifactsDir(store), manifest.id)
  await mkdir(dir, { recursive: true })
  const bodyFile = BODY_FILES[manifest.kind]
  const files = [
    ...(body === undefined ? [] : [{ name: bodyFile, data: body }]),
    { name: MANIFEST_FILE, data: `${JSON.stringify(manifest, null, 2)}\n` }
  ].map(({ name, data }) => ({
    path: join(dir, name),
    tempPath: join(dir, `${name}.${randomUUID()}.tmp`),
    data
  }))
  const bodyPath = join(dir, bodyFile)
  const backupPath = join(dir, `${bodyFile}.${randomUUID()}.tmp`)
  const hasBackup = body !== undefined && (await linkIfExists(bodyPath, backupPath))
  let renamed = 0
  try {
    for (const file of files) await writeFile(file.tempPath, file.data, { flush: true })
    for (const file of files) {
      await rename(file.tempPath, file.path)
      renamed += 1
    }
    const otherFile = BODY_FILES[manifest.kind === 'html' ? 'declarative' : 'html']
    if (body !== undefined) await rm(join(dir, otherFile), { force: true })
  } catch (error) {
    if (hasBackup && renamed > 0) await rename(backupPath, bodyPath)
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
