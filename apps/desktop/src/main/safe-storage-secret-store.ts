import type { SecretStore } from '@ultra-desktop/mcp-gateway'
import type { SafeStorage } from 'electron'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export type Encryption = Pick<SafeStorage, 'isAsyncEncryptionAvailable' | 'encryptStringAsync' | 'decryptStringAsync'>

export function createSafeStorageSecretStore(dir: string, encryption: Encryption): SecretStore {
  const fileFor = (key: string) => join(dir, `${Buffer.from(key).toString('base64url')}.bin`)
  return {
    async get(key) {
      let encrypted: Buffer
      try {
        encrypted = await readFile(fileFor(key))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
      }
      return (await encryption.decryptStringAsync(encrypted)).result
    },

    async set(key, value) {
      if (!(await encryption.isAsyncEncryptionAvailable())) {
        throw new Error('OS encryption is unavailable; refusing to store secrets')
      }
      const encrypted = await encryption.encryptStringAsync(value)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const file = fileFor(key)
      await writeFile(`${file}.tmp`, encrypted, { mode: 0o600 })
      await rename(`${file}.tmp`, file)
    },

    async delete(key) {
      await rm(fileFor(key), { force: true })
    }
  }
}
