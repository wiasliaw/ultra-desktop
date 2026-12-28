import { open, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'

/** The path of `name` inside `root`, or undefined when that path is not a direct child of `root`. */
export function directChild(root: string, name: string): string | undefined {
  const parent = resolve(root)
  const child = resolve(parent, name)
  return dirname(child) === parent && basename(child) === name ? child : undefined
}

export async function readTextFile(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (isMissingFile(error)) return undefined
    throw error
  }
}

/**
 * Replaces a file in one step: a reader finds the old content or the new one,
 * also when the app dies in between. The temporary file has a fixed name, so
 * the next write replaces one that a dead app left. Two writes of the same
 * file must not run at the same time.
 */
export async function replaceFile(path: string, data: string | Uint8Array): Promise<void> {
  const tempPath = `${path}.tmp`
  await writeFile(tempPath, data, { flush: true })
  await rename(tempPath, path)
}

/** The same for a content in many parts. Does not join them, because each copy of a large content stays in memory for a while. */
export async function replaceFileWithParts(path: string, parts: readonly Uint8Array[]): Promise<void> {
  const tempPath = `${path}.tmp`
  const file = await open(tempPath, 'w')
  try {
    const { bytesWritten } = await file.writev(parts)
    if (bytesWritten !== parts.reduce((sum, part) => sum + part.length, 0)) throw new Error('the disk took only a part of the file')
    await file.sync()
  } finally {
    await file.close()
  }
  await rename(tempPath, path)
}

export function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}
