import { parseServerUrl, type ConnectorListStore } from '@ultra-desktop/mcp-gateway'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'

const ConnectorListSchema = z.array(
  z.object({
    id: z.string().regex(/^[a-z0-9-]{1,32}$/),
    name: z.string(),
    url: z.string().refine((url) => parseServerUrl(url) !== undefined, 'not an allowed server URL')
  })
)

export function createConnectorListStore(file: string): ConnectorListStore {
  return {
    async load() {
      let text: string
      try {
        text = await readFile(file, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw error
      }
      return ConnectorListSchema.parse(JSON.parse(text))
    },

    async save(connectors) {
      await mkdir(dirname(file), { recursive: true })
      const tempFile = `${file}.${randomUUID()}.tmp`
      try {
        await writeFile(tempFile, `${JSON.stringify(connectors, null, 2)}\n`, { flush: true, mode: 0o600 })
        await rename(tempFile, file)
      } catch (error) {
        await rm(tempFile, { force: true })
        throw error
      }
    }
  }
}
