import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

/**
 * An empty folder for a test that writes or deletes files. It sits four levels
 * inside a folder that belongs to the test, with a file beside each level, so a
 * path that climbs out of it lands where the test sees the damage.
 */
export async function createOwnedFolder(): Promise<{ readonly path: string; remove(): Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), 'ultra-desktop-test-'))
  const path = join(root, 'one', 'two', 'three', 'four')
  await mkdir(path, { recursive: true })
  const outside: string[] = []
  for (let dir = path; dir !== root; dir = dirname(dir)) outside.push(join(dirname(dir), 'outside.txt'))
  await Promise.all(outside.map((file) => writeFile(file, file)))
  return {
    path,
    async remove() {
      for (const file of outside) if ((await readFile(file, 'utf8')) !== file) throw new Error(`The test changed ${file}`)
      await rm(root, { recursive: true, force: true })
    }
  }
}
