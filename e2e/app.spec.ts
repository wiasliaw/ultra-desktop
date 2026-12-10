import { readdir } from 'node:fs/promises'
import { expect, test } from './fixtures'

test('main window title is Ultra Desktop', async ({ electronApp }) => {
  const window = await electronApp.firstWindow()
  await expect(window).toHaveTitle('Ultra Desktop')
  await expect
    .poll(() => electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getTitle()))
    .toBe('Ultra Desktop')
})

test('app keeps user data in the per-test directory', async ({ electronApp, userDataDir }) => {
  expect(await electronApp.evaluate(({ app }) => app.getPath('userData'))).toBe(userDataDir)
  await electronApp.firstWindow()
  await expect.poll(() => readdir(userDataDir)).not.toHaveLength(0)
})
