import { join } from 'node:path'
import { expect, it } from 'vitest'
import { directChild } from './files'

// This check only names paths. It touches no file, so it is safe to break.
it('accepts a path only when it is a direct child of the folder', () => {
  const root = join('/', 'one', 'two', 'three', 'root')
  expect(directChild(root, 'child')).toBe(join(root, 'child'))
  for (const name of ['..', '../..', '../sibling', '.', '', 'a/b', 'a/..', '/etc', `${root}/../x`]) {
    expect(directChild(root, name), name).toBeUndefined()
  }
})
