import { test as base, _electron as electron, type ElectronApplication } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brokenClaude, writeFakeClaude } from '../fixtures/fake-claude'

export { expect } from '@playwright/test'

const SYSTEM_PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin']

async function withTempDir(use: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'ultra-desktop-e2e-'))
  try {
    await use(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export const test = base.extend<{
  userDataDir: string
  homeDir: string
  claudeBinDir: string
  electronApp: ElectronApplication
}>({
  userDataDir: async ({}, use) => withTempDir(use),
  homeDir: async ({}, use) => withTempDir(use),
  claudeBinDir: async ({}, use) =>
    withTempDir(async (dir) => {
      await writeFakeClaude(dir, brokenClaude)
      await use(dir)
    }),
  electronApp: async ({ userDataDir, homeDir, claudeBinDir }, use) => {
    const app = await electron.launch({
      args: ['.'],
      env: {
        ...process.env,
        HOME: homeDir,
        PATH: [claudeBinDir, ...SYSTEM_PATH].join(':'),
        ULTRA_USER_DATA_DIR: userDataDir
      }
    })
    await use(app)
    await app.close()
  }
})
