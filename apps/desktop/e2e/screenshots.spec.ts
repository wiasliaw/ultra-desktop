import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { samples, writeFakeClaude } from '../fixtures/fake-claude'
import { addConnector, approveAuthorizationInBrowser, leaveAuthorizationPending, noteTools, readyClaude, send, test } from './fixtures'
import type { Page } from '@playwright/test'

const outDir = process.env.SCREENSHOT_DIR ? resolve(process.env.SCREENSHOT_DIR) : undefined

test.skip(!outDir, 'set SCREENSHOT_DIR to write the screenshots that the docs and pull requests use')
test.beforeAll(async () => {
  await mkdir(outDir!, { recursive: true })
})

const shot = (window: Page, name: string) => window.screenshot({ path: join(outDir!, `${name}.png`), animations: 'disabled' })

test('shell screenshots', async ({ window, claudeBinDir }) => {
  await window.getByRole('button', { name: 'Check again' }).waitFor()
  await shot(window, 'shell-setup-guide')

  await writeFakeClaude(claudeBinDir, { version: samples.version, authStatus: samples.authStatusLoggedIn })
  await window.getByRole('button', { name: 'Check again' }).click()
  await window.getByRole('heading', { name: 'What do you want to build?' }).waitFor()
  await shot(window, 'shell-light')

  await window.emulateMedia({ colorScheme: 'dark' })
  await shot(window, 'shell-dark')

  await window.getByRole('button', { name: 'Hide sidebar' }).click()
  await window.getByRole('button', { name: 'Show sidebar' }).waitFor()
  await shot(window, 'shell-dark-sidebar-collapsed')
})

test.describe('with the AI account ready', () => {
  test.use({ claude: readyClaude })

  test('connector screenshots', async ({ electronApp, window, startMcpServer }) => {
    await window.getByRole('heading', { name: 'What do you want to build?' }).waitFor()
    const notes = await startMcpServer({ name: 'notes', title: 'Notes', tools: noteTools() })
    const tasks = await startMcpServer({ name: 'tasks', title: 'Tasks', tools: [{ name: 'list_tasks', readOnly: true }] })

    await addConnector(window, 'http://127.0.0.1:9/mcp')
    await window.getByRole('alert').waitFor()
    await shot(window, 'connector-add-error')

    await leaveAuthorizationPending(electronApp)
    await window.getByRole('textbox', { name: 'MCP server URL' }).fill(notes.mcpUrl)
    await window.getByRole('button', { name: 'Connect', exact: true }).click()
    await window.getByRole('button', { name: 'Cancel' }).waitFor()
    await shot(window, 'connector-add-authorizing')
    await window.getByRole('button', { name: 'Cancel' }).click()

    await approveAuthorizationInBrowser(electronApp)
    await window.getByRole('button', { name: 'Connect', exact: true }).click()
    await window.getByRole('button', { name: 'Remove Notes' }).waitFor()
    await addConnector(window, tasks.mcpUrl)
    await window.getByRole('button', { name: 'Remove Tasks' }).waitFor()
    await shot(window, 'connectors-connected')

    await window.getByRole('button', { name: 'Remove Tasks' }).click()
    await window.getByRole('button', { name: 'Remove', exact: true }).waitFor()
    await shot(window, 'connector-remove-confirm')
  })

  test('chat screenshots', async ({ electronApp, window, agent, startMcpServer }) => {
    const notes = await startMcpServer({
      name: 'notes',
      title: 'Notes',
      tools: noteTools([
        { id: 1, title: 'Buy milk' },
        { id: 2, title: 'Call the plumber' }
      ])
    })
    const tasks = await startMcpServer({ name: 'tasks', title: 'Tasks', tools: [{ name: 'list_tasks', readOnly: true, handler: () => ({ tasks: [] }) }] })
    await approveAuthorizationInBrowser(electronApp)
    await addConnector(window, notes.mcpUrl)
    await window.getByRole('button', { name: 'Remove Notes' }).waitFor()
    await addConnector(window, tasks.mcpUrl)
    await window.getByRole('button', { name: 'Remove Tasks' }).waitFor()

    await agent.script([
      { type: 'think', text: 'Reading the notes.' },
      { type: 'callTool', server: 'notes', tool: 'list_notes' },
      { type: 'callTool', server: 'tasks', tool: 'list_tasks' },
      {
        type: 'say',
        text: 'You have **2 notes** and no open tasks.\n\n| Note | Status |\n|---|---|\n| Buy milk | Open |\n| Call the plumber | Open |\n\nI can add a note for you. For example:\n\n- `Renew the passport`\n- `Book the dentist`'
      },
      { type: 'end' },
      { type: 'say', text: 'Adding it now.' },
      { type: 'callTool', server: 'notes', tool: 'create_note', arguments: { title: 'Renew the passport', body: 'Before March' } },
      { type: 'say', text: 'The note **Renew the passport** now exists.' },
      { type: 'end' },
      { type: 'say', text: 'One moment.' },
      { type: 'exit', code: 1 },
      { type: 'end' }
    ])
    await send(window, 'What is in my notes and tasks?')
    await window.getByText('I can add a note for you.').waitFor()
    await window.getByRole('button', { name: 'Send' }).waitFor()
    await shot(window, 'chat-conversation')

    await send(window, 'Add a note: renew the passport before March')
    await window.getByRole('button', { name: 'Allow once' }).waitFor()
    await shot(window, 'chat-write-approval')
    await window.emulateMedia({ colorScheme: 'dark' })
    await shot(window, 'chat-write-approval-dark')
    await window.emulateMedia({ colorScheme: 'light' })
    await window.getByRole('button', { name: 'Allow once' }).click()
    await window.getByText('now exists.').waitFor()
    await window.getByRole('button', { name: 'Send' }).waitFor()
    await shot(window, 'chat-write-done')

    await send(window, 'Thanks')
    await window.getByRole('button', { name: 'Restart conversation' }).waitFor()
    await shot(window, 'chat-agent-stopped')
  })
})
