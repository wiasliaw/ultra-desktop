import { readdir, readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'

const packageRoot = new URL('../', import.meta.url)

it('depends on no other workspace package', async () => {
  const manifest = JSON.parse(await readFile(new URL('package.json', packageRoot), 'utf8')) as Record<string, Record<string, string> | undefined>
  const dependencies = { ...manifest.dependencies, ...manifest.devDependencies, ...manifest.peerDependencies }
  const workspaceDependencies = Object.entries(dependencies).filter(
    ([name, version]) => name.startsWith('@ultra-desktop/') || version.startsWith('workspace:')
  )
  expect(workspaceDependencies).toEqual([])
})

it('does not import electron', async () => {
  const files = (await readdir(packageRoot, { recursive: true }))
    .filter((file) => file.endsWith('.ts') && !file.startsWith('node_modules'))
  expect(files.length).toBeGreaterThan(0)
  const importers: string[] = []
  for (const file of files) {
    const source = await readFile(new URL(file, packageRoot), 'utf8')
    if (/(?:\bfrom|\bimport|\bimport\s*\(|\brequire\s*\()\s*['"]electron(?:\/[^'"]*)?['"]/.test(source)) importers.push(file)
  }
  expect(importers).toEqual([])
})
