import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createSafeStorageSecretStore, type Encryption } from './safe-storage-secret-store'

function reversingEncryption(available = true): Encryption {
  return {
    isAsyncEncryptionAvailable: async () => available,
    encryptStringAsync: async (plainText) => Buffer.from(plainText, 'utf8').reverse(),
    decryptStringAsync: async (encrypted) => ({
      result: Buffer.from(encrypted).reverse().toString('utf8'),
      shouldReEncrypt: false
    })
  }
}

async function storeDir() {
  const root = await mkdtemp(join(tmpdir(), 'ultra-secret-store-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return join(root, 'secrets')
}

describe('createSafeStorageSecretStore', () => {
  it('writes only the encrypted bytes and reads the value back', async () => {
    const dir = await storeDir()
    const store = createSafeStorageSecretStore(dir, reversingEncryption())

    await store.set('mcp-connector:linear', 'plain-secret-value')

    const files = await readdir(dir)
    expect(files).toHaveLength(1)
    const bytes = await readFile(join(dir, files[0]!))
    expect(bytes.includes('plain-secret-value')).toBe(false)
    expect(await store.get('mcp-connector:linear')).toBe('plain-secret-value')
  })

  it('returns undefined for a missing key and after delete', async () => {
    const store = createSafeStorageSecretStore(await storeDir(), reversingEncryption())
    expect(await store.get('mcp-connector:linear')).toBeUndefined()

    await store.set('mcp-connector:linear', 'value')
    await store.delete('mcp-connector:linear')

    expect(await store.get('mcp-connector:linear')).toBeUndefined()
  })

  it('refuses to write when OS encryption is unavailable', async () => {
    const dir = await storeDir()
    const store = createSafeStorageSecretStore(dir, reversingEncryption(false))

    await expect(store.set('mcp-connector:linear', 'plain-secret-value')).rejects.toThrow('OS encryption is unavailable')

    await expect(readdir(dir)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
