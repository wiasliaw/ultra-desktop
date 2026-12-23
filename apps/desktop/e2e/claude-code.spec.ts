import { readFakeClaudeCalls, samples, writeFakeClaude } from '../fixtures/fake-claude'
import { expect, test } from './fixtures'

test('guide screens lead from not installed to ready', async ({ electronApp, claudeBinDir }) => {
  const window = await electronApp.firstWindow()
  const heading = window.getByRole('heading', { name: 'Connect your AI account' })
  const copyButton = window.getByRole('button', { name: 'Copy command' })
  const checkAgainButton = window.getByRole('button', { name: 'Check again' })
  const clipboardText = () => electronApp.evaluate(({ clipboard }) => clipboard.readText())
  await electronApp.evaluate(({ clipboard }) => clipboard.clear())

  await expect(heading).toBeVisible()
  await expect(window.getByText('Ultra Desktop runs Claude Code. Install it in your terminal first:', { exact: true })).toBeVisible()
  await expect(window.getByText('curl -fsSL https://claude.ai/install.sh | bash', { exact: true })).toBeVisible()
  await expect(copyButton).toBeVisible()
  await expect(checkAgainButton).toBeVisible()
  await copyButton.click()
  await expect.poll(clipboardText).toBe('curl -fsSL https://claude.ai/install.sh | bash')

  await writeFakeClaude(claudeBinDir, { version: samples.version, authStatus: samples.authStatusLoggedOut })
  await checkAgainButton.click()
  await expect(
    window.getByText(
      'Claude Code is installed. Run this command in your terminal to sign in with your Claude account:',
      { exact: true }
    )
  ).toBeVisible()
  await expect(window.getByText('claude auth login', { exact: true })).toBeVisible()
  await expect(copyButton).toBeVisible()
  await expect(checkAgainButton).toBeVisible()
  await copyButton.click()
  await expect.poll(clipboardText).toBe('claude auth login')

  await writeFakeClaude(claudeBinDir, { version: samples.version, authStatus: samples.authStatusLoggedIn })
  await checkAgainButton.click()
  await expect(window.getByRole('heading', { name: 'What do you want to build?' })).toBeVisible()
  await expect(heading).toHaveCount(0)
  await expect(copyButton).toHaveCount(0)
  await expect(checkAgainButton).toHaveCount(0)

  expect(new Set(await readFakeClaudeCalls(claudeBinDir))).toEqual(new Set(['--version', 'auth status --json']))
})
