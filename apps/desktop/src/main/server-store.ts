import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { ToolRefSchema, toolKey } from './artifact-store'
import { ConnectorIdSchema } from './connector-list-store'
import { directChild, isMissingFile, readTextFile, replaceFile } from './files'
import { jsonSchemaProblem } from './json-schema'
import { MAX_CODE_BYTES } from './server-code'
import { readStorage } from './server-storage'

/** The agent gets the tools of all local servers on one MCP server with this name. */
export const LOCAL_SERVER_NAME = 'local'

// The full name of a tool is `mcp__local__<id>__<tool>`, and Claude Code leaves
// out a tool whose full name is longer than 128 characters. An id has at most 32.
export const MAX_TOOL_NAME_LENGTH = 128 - `mcp__${LOCAL_SERVER_NAME}__`.length - 32 - '__'.length

// The agent gets the manifest of each running server with each message. The
// limit also bounds the work of the checks, which run in the main process.
export const MAX_MANIFEST_BYTES = 64 * 1024

const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/)

export const ServerIdSchema = ConnectorIdSchema.brand<'ServerId'>()

const ToolNameSchema = z
  .string()
  .max(MAX_TOOL_NAME_LENGTH, { error: (issue) => `"${issue.input}" is too long. Use at most ${MAX_TOOL_NAME_LENGTH} characters.` })
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/, {
    error: (issue) => `"${issue.input}" is not a tool name. Use letters, digits, "_" and "-", and start with a letter or a digit.`
  })
  .refine((name) => !name.includes('__'), { error: (issue) => `"${issue.input}" contains "__", which separates the server from the tool. Use one "_".` })

const InputSchemaSchema = z.looseObject({ type: z.literal('object') }).superRefine((schema, context) => {
  const problem = jsonSchemaProblem(schema)
  if (problem) context.addIssue({ code: 'custom', message: `not a valid JSON Schema (draft 2020-12): ${problem}` })
})

const ServerToolSchema = z.strictObject({
  name: ToolNameSchema,
  description: z.string().trim().min(1),
  inputSchema: InputSchemaSchema,
  readOnly: z.boolean()
})

const manifestFields = {
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1),
  tools: z.array(ServerToolSchema).min(1).superRefine(noRepeats((tool) => tool.name, (tool) => `the tool "${tool.name}"`)),
  upstream: z
    .array(ToolRefSchema)
    .default([])
    .superRefine(noRepeats(toolKey, (ref) => `the upstream tool ${ref.connector}/${ref.tool}`))
}

/** What the agent writes. */
const ServerDefinitionSchema = z.strictObject({
  ...manifestFields,
  code: z
    .string()
    .min(1)
    .refine((code) => Buffer.byteLength(code) <= MAX_CODE_BYTES, `the code is larger than ${MAX_CODE_BYTES / 1024 / 1024} MB. Make it shorter.`)
})

const ServerManifestSchema = z.strictObject({
  id: ServerIdSchema,
  ...manifestFields,
  /** The hash of the code, which is also in the name of the code file. */
  codeHash: Sha256Schema,
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true })
})

/** A hash over everything that the agent wrote and the id. Two versions are equal when nothing of that differs. */
const ServerVersionSchema = Sha256Schema.brand<'ServerVersion'>()

const ServerApprovalSchema = z.strictObject({
  version: ServerVersionSchema,
  /** The URL that the user saw for each connector in `upstream`, by connector id. */
  upstreamUrls: z.record(z.string(), z.string().min(1)),
  approvedAt: z.iso.datetime({ offset: true })
})

export type ServerId = z.infer<typeof ServerIdSchema>
export type ServerDefinition = z.infer<typeof ServerDefinitionSchema>
export type ServerManifest = z.infer<typeof ServerManifestSchema>
export type ServerVersion = z.infer<typeof ServerVersionSchema>
export type ServerApproval = z.infer<typeof ServerApprovalSchema>

export interface StoredServer {
  readonly manifest: ServerManifest
  readonly code: string
  readonly version: ServerVersion
  /** The last approval, which can be for another version or another URL. `isApproved` decides whether it counts. */
  readonly approval?: ServerApproval
}

/** The URL that each connector points at now, by connector id. */
export type ConnectorUrls = ReadonlyMap<string, string>

export type ServerStore = { readonly userDataDir: string }

export type Result<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E }

export type ReadServerError =
  | { readonly kind: 'not-found'; readonly id: string }
  | { readonly kind: 'damaged'; readonly id: string; readonly problems: readonly string[] }

/** Something in the definition that the agent can correct. Each problem names the item. */
export type InvalidDefinition = { readonly kind: 'invalid'; readonly problems: readonly string[] }

const MANIFEST_FILE = 'manifest.json'
const APPROVAL_FILE = 'approval.json'
const STORAGE_FILE = 'storage.json'
const SNAPSHOT_FILE = 'snapshot.json'
const CODE_PREFIX = 'code-'

export function parseServerDefinition(raw: Readonly<Record<string, unknown>>): Result<ServerDefinition, InvalidDefinition> {
  const { code: _code, ...manifest } = raw
  if (Buffer.byteLength(JSON.stringify(manifest)) > MAX_MANIFEST_BYTES) {
    return invalid([`the name, the description, the tools and the upstream list are together larger than ${MAX_MANIFEST_BYTES / 1024} KB. Make them shorter.`])
  }
  const parsed = ServerDefinitionSchema.safeParse(raw)
  return parsed.success ? { ok: true, value: parsed.data } : invalid(problemsOf(parsed.error))
}

export function invalid(problems: readonly string[]): Result<never, InvalidDefinition> {
  return { ok: false, error: { kind: 'invalid', problems } }
}

/** What the agent wrote for a stored server. */
export function definitionOf({ manifest, code }: StoredServer): ServerDefinition {
  const { name, description, tools, upstream } = manifest
  return { name, description, tools, upstream, code }
}

export function hasSameContent(server: StoredServer, definition: ServerDefinition): boolean {
  return versionOf(changedManifest(server.manifest, definition)) === server.version
}

/**
 * Whether the user approved exactly this version, and each of its connectors
 * still points at the server that the user saw. A connector that is gone does
 * not end the approval: a call to it fails, and no local server can take its id
 * (see `declaredConnectors`).
 */
export function isApproved({ manifest, version, approval }: StoredServer, urls: ConnectorUrls): boolean {
  return (
    approval?.version === version &&
    manifest.upstream.every(({ connector }) => {
      const url = urls.get(connector)
      return url === undefined || url === approval.upstreamUrls[connector]
    })
  )
}

/**
 * The approval that a server keeps after the agent changes it, or undefined
 * when the user must approve again: no approval counted before the change, the
 * server can reach something new, or it declares an upstream tool that writes.
 */
export function keptApproval(
  current: StoredServer,
  next: ServerDefinition,
  { urls, upstreamWrites }: { readonly urls: ConnectorUrls; readonly upstreamWrites: boolean }
): ServerApproval | undefined {
  const tools = new Set(current.manifest.tools.map((tool) => tool.name))
  const upstream = new Set(current.manifest.upstream.map(toolKey))
  const grew = next.tools.some((tool) => !tools.has(tool.name)) || next.upstream.some((ref) => !upstream.has(toolKey(ref)))
  if (!isApproved(current, urls) || grew || upstreamWrites) return undefined
  return current.approval
}

/** The ids that no new server can get, also when the server in the folder is damaged. */
export async function serverIds(store: ServerStore): Promise<ServerId[]> {
  const names = await readdir(serversDir(store)).catch((error: unknown) => {
    if (isMissingFile(error)) return []
    throw error
  })
  return names.flatMap((name) => ServerIdSchema.safeParse(name).data ?? [])
}

/**
 * The connectors that the stored servers declare as upstream. No new server can
 * get one of these ids, also when the user removed the connector. Otherwise an
 * approved upstream tool would then name a tool of a local server. A folder
 * whose manifest cannot be read declares nothing, and does not stop a create.
 */
export async function declaredConnectors(store: ServerStore): Promise<string[]> {
  const manifests = await Promise.all((await serverIds(store)).map((id) => readManifest(folderOf(store, id)).catch(() => undefined)))
  return manifests.flatMap((manifest) => manifest?.data?.upstream.map(({ connector }) => connector) ?? [])
}

export async function readServer(store: ServerStore, id: string): Promise<Result<StoredServer, ReadServerError>> {
  const dir = serverDir(store, id)
  const parsed = dir === undefined ? undefined : await readManifest(dir)
  if (dir === undefined || parsed === undefined) return { ok: false, error: { kind: 'not-found', id } }
  const damaged = (problems: readonly string[]) => ({ ok: false, error: { kind: 'damaged', id, problems } }) as const

  if (!parsed.success) return damaged(problemsOf(parsed.error))
  const manifest = parsed.data
  if (manifest.id !== id) return damaged([`id: ${manifest.id} does not match the folder`])
  const code = await readTextFile(join(dir, codeFile(manifest)))
  if (code === undefined || sha256(code) !== manifest.codeHash) return damaged(['the code file is missing or changed'])

  // An approval that cannot be read counts as none.
  const approval = ServerApprovalSchema.safeParse(parseJson((await readTextFile(join(dir, APPROVAL_FILE))) ?? '')).data
  return { ok: true, value: { manifest, code, version: versionOf(manifest), approval } }
}

async function readManifest(dir: string) {
  const text = await readTextFile(join(dir, MANIFEST_FILE))
  return text === undefined ? undefined : ServerManifestSchema.safeParse(parseJson(text))
}

/** Stores a new server without an approval. The folder gets its name in the last step, so a server exists completely or not at all. */
export async function createServer(store: ServerStore, id: ServerId, definition: ServerDefinition): Promise<StoredServer> {
  const now = new Date().toISOString()
  const { code, ...fields } = definition
  const manifest: ServerManifest = { id, ...fields, codeHash: sha256(code), createdAt: now, updatedAt: now }
  const newDir = join(serversDir(store), `.new-${randomUUID()}`)
  await mkdir(newDir, { recursive: true })
  try {
    await writeFile(join(newDir, codeFile(manifest)), code, { flush: true })
    await writeFile(join(newDir, STORAGE_FILE), '{}\n', { flush: true })
    await writeFile(join(newDir, MANIFEST_FILE), toJson(manifest), { flush: true })
    await rename(newDir, folderOf(store, id))
  } catch (error) {
    await rm(newDir, { recursive: true, force: true })
    throw error
  }
  return { manifest, code, version: versionOf(manifest) }
}

/**
 * Replaces the content of a server. The program must not run, because it can
 * change the storage during the copy. `kept` is the approval that moves to the
 * new version. The manifest names its code file, so the one step that replaces
 * the manifest replaces both. When the app dies before that step, the old
 * version is complete. When it dies after it, the new one is. An approval that
 * ends is deleted before that step, and one that stays moves after it, so the
 * worst case is one question too many.
 */
export async function updateServer(
  store: ServerStore,
  current: StoredServer,
  definition: ServerDefinition,
  kept: ServerApproval | undefined
): Promise<StoredServer> {
  const { code } = definition
  const manifest = { ...changedManifest(current.manifest, definition), updatedAt: new Date().toISOString() }
  const version = versionOf(manifest)
  const approval = kept && { ...kept, version }
  const dir = folderOf(store, manifest.id)

  // A storage file that the app cannot read is no way back, so the last good snapshot stays.
  const { storage, snapshot } = dataFiles(store, manifest.id)
  if ((await readStorage(storage))?.ok) await replaceFile(snapshot, await readFile(storage))
  await replaceFile(join(dir, codeFile(manifest)), code)
  if (!approval) await rm(join(dir, APPROVAL_FILE), { force: true })
  await replaceFile(join(dir, MANIFEST_FILE), toJson(manifest))
  if (approval) await writeServerApproval(store, manifest.id, approval)

  const oldCode = (await readdir(dir)).filter((name) => name.startsWith(CODE_PREFIX) && name !== codeFile(manifest))
  await Promise.all(oldCode.map((name) => rm(join(dir, name), { force: true })))
  return { manifest, code, version, approval }
}

/** Deletes the folder of a server with everything in it, also when it holds no manifest. The program must not run. */
export async function deleteServer(store: ServerStore, id: ServerId): Promise<void> {
  const dir = folderOf(store, id)
  // The manifest goes last, so a server that is half gone still has its name for the user, who can remove it again.
  // A link is not a folder here: only the link goes away, and not what it leads to.
  const names = (await lstat(dir)).isDirectory() ? await readdir(dir) : []
  for (const name of names) if (name !== MANIFEST_FILE) await rm(join(dir, name), { recursive: true, force: true })
  await rm(dir, { recursive: true, force: true })
}

/** The files with the data of a server. */
export function dataFiles(store: ServerStore, id: ServerId): { readonly storage: string; readonly snapshot: string } {
  const dir = folderOf(store, id)
  return { storage: join(dir, STORAGE_FILE), snapshot: join(dir, SNAPSHOT_FILE) }
}

/** Only an answer of the user leads here, or an update that keeps such an answer. */
export async function writeServerApproval(store: ServerStore, id: ServerId, approval: ServerApproval): Promise<void> {
  await replaceFile(join(folderOf(store, id), APPROVAL_FILE), toJson(approval))
}

function changedManifest(manifest: ServerManifest, { code, ...fields }: ServerDefinition): ServerManifest {
  return { ...manifest, ...fields, codeHash: sha256(code) }
}

function versionOf({ id, name, description, tools, upstream, codeHash }: ServerManifest): ServerVersion {
  return ServerVersionSchema.parse(sha256(JSON.stringify([id, name, description, tools, upstream, codeHash])))
}

/**
 * The folder of one server, or undefined when the id cannot name one. Two
 * checks that do not depend on each other: the format of the id, and the folder
 * is a direct child of the servers folder. Every path that holds an id comes
 * from here.
 */
function serverDir(store: ServerStore, id: string): string | undefined {
  return ServerIdSchema.safeParse(id).success ? directChild(serversDir(store), id) : undefined
}

function folderOf(store: ServerStore, id: ServerId): string {
  const dir = serverDir(store, id)
  if (dir === undefined) throw new Error(`"${id}" is not a server id`)
  return dir
}

function serversDir(store: ServerStore): string {
  return join(store.userDataDir, 'servers')
}

function codeFile({ codeHash }: ServerManifest): string {
  return `${CODE_PREFIX}${codeHash}.js`
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function toJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function problemsOf(error: z.ZodError): string[] {
  return error.issues.map((issue) => (issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message))
}

function noRepeats<T>(keyOf: (item: T) => string, nameOf: (item: T) => string) {
  return (items: readonly T[], context: z.RefinementCtx): void => {
    const seen = new Set<string>()
    items.forEach((item, index) => {
      if (seen.has(keyOf(item))) context.addIssue({ code: 'custom', path: [index], message: `${nameOf(item)} is in the list twice. Rename or remove one.` })
      seen.add(keyOf(item))
    })
  }
}
