import { test as base, _electron as electron, type ElectronApplication } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export { expect } from '@playwright/test'

export const test = base.extend<{ userDataDir: string; electronApp: ElectronApplication }>({
  userDataDir: async ({}, use) => {
    const dir = await mkdtemp(join(tmpdir(), 'ultra-desktop-e2e-'))
    await use(dir)
    await rm(dir, { recursive: true, force: true })
  },
  electronApp: async ({ userDataDir }, use) => {
    const app = await electron.launch({
      args: ['.'],
      env: { ...process.env, ULTRA_USER_DATA_DIR: userDataDir }
    })
    await use(app)
    await app.close()
  }
})
