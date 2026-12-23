import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { samples, writeFakeClaude } from '../fixtures/fake-claude'
import { test } from './fixtures'

const outDir = process.env.SCREENSHOT_DIR ? resolve(process.env.SCREENSHOT_DIR) : undefined

test.skip(!outDir, 'set SCREENSHOT_DIR to write the screenshots that the docs and pull requests use')

test('shell screenshots', async ({ electronApp, claudeBinDir }) => {
  await mkdir(outDir!, { recursive: true })
  const window = await electronApp.firstWindow()
  const shot = (name: string) => window.screenshot({ path: join(outDir!, `${name}.png`), animations: 'disabled' })

  await window.getByRole('button', { name: 'Check again' }).waitFor()
  await shot('shell-setup-guide')

  await writeFakeClaude(claudeBinDir, { version: samples.version, authStatus: samples.authStatusLoggedIn })
  await window.getByRole('button', { name: 'Check again' }).click()
  await window.getByRole('heading', { name: 'What do you want to build?' }).waitFor()
  await shot('shell-light')

  await window.emulateMedia({ colorScheme: 'dark' })
  await shot('shell-dark')

  await window.getByRole('button', { name: 'Hide sidebar' }).click()
  await window.getByRole('button', { name: 'Show sidebar' }).waitFor()
  await shot('shell-dark-sidebar-collapsed')
})
