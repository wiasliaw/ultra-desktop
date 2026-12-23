import type { Connector } from '@ultra-desktop/mcp-gateway'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createConnectorListStore } from './connector-list-store'

const notes: Connector = { id: 'notes', name: 'Team Notes', url: 'https://notes.example/mcp' }
const tasks: Connector = { id: 'tasks-2', name: 'Tasks', url: 'http://127.0.0.1:4000/mcp' }

async function userDataDir() {
  const dir = await mkdtemp(join(tmpdir(), 'ultra-connectors-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return dir
}

describe('createConnectorListStore', () => {
  it('returns an empty list when the file does not exist', async () => {
    const store = createConnectorListStore(join(await userDataDir(), 'connectors.json'))
    expect(await store.load()).toEqual([])
  })

  it('reads back the last saved list and leaves no temp file', async () => {
    const dir = await userDataDir()
    const file = join(dir, 'connectors.json')
    const store = createConnectorListStore(file)

    await store.save([notes])
    await store.save([notes, tasks])

    expect(await createConnectorListStore(file).load()).toEqual([notes, tasks])
    expect(await readdir(dir)).toEqual(['connectors.json'])
  })

  it('keeps the old file and removes the temp file when a save fails', async () => {
    const dir = await userDataDir()
    const file = join(dir, 'connectors.json')
    await mkdir(file)

    await expect(createConnectorListStore(file).save([notes])).rejects.toThrow()

    expect(await readdir(dir)).toEqual(['connectors.json'])
  })

  it.each([
    ['no JSON', '[{"id":'],
    ['no list', '{}'],
    ['a missing field', '[{"id":"notes","name":"Notes"}]'],
    ['an id that is not a slug', JSON.stringify([{ ...notes, id: '../notes' }])],
    ['a URL that is not http or https', JSON.stringify([{ ...notes, url: 'file:///etc/hosts' }])],
    ['an http URL to another computer', JSON.stringify([{ ...notes, url: 'http://notes.example/mcp' }])],
    ['a password in a URL', JSON.stringify([{ ...notes, url: 'https://user:secret@notes.example/mcp' }])]
  ])('refuses to load a file with %s and leaves the file as it is', async (_, text) => {
    const file = join(await userDataDir(), 'connectors.json')
    await writeFile(file, text)

    await expect(createConnectorListStore(file).load()).rejects.toThrow()

    expect(await readFile(file, 'utf8')).toBe(text)
  })
})
