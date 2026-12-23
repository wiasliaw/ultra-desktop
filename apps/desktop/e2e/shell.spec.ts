import { samples, writeFakeClaude } from '../fixtures/fake-claude'
import { expect, test } from './fixtures'

test('sidebar collapses and expands, and the choice survives a reload', async ({ electronApp }) => {
  const window = await electronApp.firstWindow()
  const sidebar = window.getByRole('complementary', { name: 'Sidebar' })
  await expect(sidebar).toBeVisible()
  await expect(sidebar.getByRole('heading', { name: 'Artifacts' })).toBeVisible()
  await expect(sidebar.getByRole('heading', { name: 'Connectors' })).toBeVisible()

  await window.getByRole('button', { name: 'Hide sidebar' }).press('Enter')
  await expect(sidebar).toBeHidden()
  await expect(window.getByRole('button', { name: 'Show sidebar' })).toBeFocused()
  await expect.poll(async () => (await window.locator('aside').boundingBox())?.width).toBe(0)

  await window.reload()
  await expect(window.getByRole('button', { name: 'Show sidebar' })).toBeVisible()
  await expect(window.getByRole('complementary', { name: 'Sidebar' })).toBeHidden()

  await window.getByRole('button', { name: 'Show sidebar' }).press('Enter')
  await expect(window.getByRole('complementary', { name: 'Sidebar' })).toBeVisible()
  await expect(window.getByRole('button', { name: 'Hide sidebar' })).toBeFocused()
})

test('the chat column reaches the right window edge while no artifact is open', async ({ electronApp, claudeBinDir }) => {
  await writeFakeClaude(claudeBinDir, { version: samples.version, authStatus: samples.authStatusLoggedIn })
  const window = await electronApp.firstWindow()
  await expect(window.getByRole('heading', { name: 'What do you want to build?' })).toBeVisible()
  const main = await window.getByRole('main').boundingBox()
  const viewportWidth = await window.evaluate(() => document.documentElement.clientWidth)
  expect(main!.x + main!.width).toBe(viewportWidth)
})
