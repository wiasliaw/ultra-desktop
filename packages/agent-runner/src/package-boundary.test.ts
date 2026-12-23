import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const packageRoot = fileURLToPath(new URL('../', import.meta.url))

async function filesMatching(pattern: RegExp, include: (file: string) => boolean): Promise<string[]> {
  const entries = await readdir(packageRoot, { recursive: true, withFileTypes: true })
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(packageRoot, join(entry.parentPath, entry.name)))
    .filter((file) => !file.startsWith('node_modules/') && include(file))
  expect(files).toContain('src/index.ts')
  const matches: string[] = []
  for (const file of files) {
    if (pattern.test(await readFile(join(packageRoot, file), 'utf8'))) matches.push(file)
  }
  return matches
}

it('depends on no other workspace package', async () => {
  const manifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>
  const dependencies = { ...manifest.dependencies, ...manifest.devDependencies, ...manifest.peerDependencies }
  const workspaceDependencies = Object.entries(dependencies).filter(
    ([name, version]) => name.startsWith('@ultra-desktop/') || version.startsWith('workspace:')
  )
  expect(workspaceDependencies).toEqual([])
})

const electronImport = /(?:\bfrom|\bimport|\bimport\s*\(|\brequire\s*\()\s*['"]electron(?:\/[^'"]*)?['"]/

it('does not import electron', async () => {
  expect(await filesMatching(electronImport, (file) => file.endsWith('.ts'))).toEqual([])
})

it.each(['electron', 'electron/main', 'electron/common'])('finds each way to import %s', (name) => {
  const sources = [
    `import { app } from '${name}'`,
    `export * from "${name}"`,
    `import '${name}'`,
    `await import('${name}')`,
    `require('${name}')`
  ]
  expect(sources.filter((source) => !electronImport.test(source))).toEqual([])
})

it('names no specific agent outside src/testing', async () => {
  // The brackets keep this file from matching its own pattern.
  const agentName = /cl[a]ude|anthr[o]pic/i
  expect(await filesMatching(agentName, (file) => !file.startsWith('src/testing/'))).toEqual([])
})
