import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { samples, writeFakeClaude } from '../fixtures/fake-claude'
import { addConnector, approveAuthorizationInBrowser, leaveAuthorizationPending, noteTools, openPage, pointerReaches, readyClaude, sampleTasks, send, sidebarOf, taskTools, test } from './fixtures'
import { NOTES_BOARD } from './notes-board'
import { TASK_TRIAGE } from './task-triage'
import type { ElectronApplication, Page } from '@playwright/test'

const outDir = process.env.SCREENSHOT_DIR ? resolve(process.env.SCREENSHOT_DIR) : undefined

test.skip(!outDir, 'set SCREENSHOT_DIR to write the screenshots that the docs and pull requests use')
test.beforeAll(async () => {
  await mkdir(outDir!, { recursive: true })
})

async function shot(window: Page, name: string): Promise<void> {
  // An artifact frame paints from its own process, a moment after its DOM changes.
  await window.waitForTimeout(200)
  await window.screenshot({ path: join(outDir!, `${name}.png`), animations: 'disabled' })
}

// Playwright pins the app page to one colour scheme, and an artifact frame
// follows the system appearance. Setting both keeps the two in step, as they
// are for a person who uses the app.
async function setAppearance(app: ElectronApplication, window: Page, appearance: 'light' | 'dark'): Promise<void> {
  await app.evaluate(({ nativeTheme }, source) => {
    nativeTheme.themeSource = source
  }, appearance)
  await window.emulateMedia({ colorScheme: appearance })
}

test.beforeEach(async ({ electronApp, window }) => {
  await setAppearance(electronApp, window, 'light')
})

test('shell screenshots', async ({ electronApp, window, claudeBinDir }) => {
  await window.getByRole('button', { name: 'Check again' }).waitFor()
  await shot(window, 'shell-setup-guide')

  await writeFakeClaude(claudeBinDir, { version: samples.version, authStatus: samples.authStatusLoggedIn })
  await window.getByRole('button', { name: 'Check again' }).click()
  await window.getByRole('heading', { name: 'What do you want to build?' }).waitFor()
  await shot(window, 'shell-light')

  await setAppearance(electronApp, window, 'dark')
  await shot(window, 'shell-dark')

  await window.getByRole('button', { name: 'Hide sidebar' }).click()
  await window.getByRole('button', { name: 'Show sidebar' }).waitFor()
  await shot(window, 'shell-dark-sidebar-collapsed')
})

async function setWindowSize(app: ElectronApplication, window: Page, width: number, height: number): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow, session }, size) => {
      const shown = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.session === session.defaultSession)!
      shown.setContentSize(size.width, size.height)
    },
    { width, height }
  )
  await window.waitForFunction((size) => innerWidth === size.width && innerHeight === size.height, { width, height })
  // The columns follow the new size a few frames later.
  await window.waitForTimeout(300)
}

test.describe('with the AI account ready', () => {
  test.use({ claude: readyClaude })

  test('frame screenshots', async ({ electronApp, window, agent, startMcpServer }) => {
    const notes = await startMcpServer({
      name: 'notes',
      title: 'Notes',
      tools: noteTools([
        { id: 1, title: 'Buy milk', body: 'Two litres, semi-skimmed' },
        { id: 2, title: 'Call the plumber', body: 'The kitchen tap drips' }
      ])
    })
    await approveAuthorizationInBrowser(electronApp)
    await addConnector(window, notes.mcpUrl)
    await window.getByRole('button', { name: 'Remove Notes' }).waitFor()
    await shot(window, 'frame-connectors-page')

    await agent.script([
      { type: 'callTool', server: 'notes', tool: 'list_notes' },
      { type: 'callTool', server: 'ultra', tool: 'artifact_create', arguments: NOTES_BOARD },
      { type: 'say', text: 'I built **Notes board**. It lists your notes and has a form that adds a note.' },
      { type: 'end' }
    ])
    await send(window, 'Build me a board for my notes, with a form to add one')
    const panel = window.getByRole('complementary', { name: 'Artifact' })
    await panel.getByRole('button', { name: 'Allow', exact: true }).click()
    await panel.frameLocator('iframe').getByText('Call the plumber').waitFor()
    await window.getByRole('button', { name: 'Send' }).waitFor()
    await window.mouse.move(0, 0)
    await shot(window, 'frame-1280x800-light')
    await setAppearance(electronApp, window, 'dark')
    await shot(window, 'frame-1280x800-dark')

    await setWindowSize(electronApp, window, 940, 560)
    await shot(window, 'frame-940x560-dark')
    await setAppearance(electronApp, window, 'light')
    await shot(window, 'frame-940x560-light')

    await setWindowSize(electronApp, window, 1280, 800)
    await openPage(window, 'Artifacts')
    await shot(window, 'frame-artifacts-page')
    await openPage(window, 'Settings')
    await shot(window, 'frame-settings-page')
  })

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
    await setAppearance(electronApp, window, 'dark')
    await shot(window, 'chat-write-approval-dark')
    await setAppearance(electronApp, window, 'light')
    await window.getByRole('button', { name: 'Allow once' }).click()
    await window.getByText('now exists.').waitFor()
    await window.getByRole('button', { name: 'Send' }).waitFor()
    await shot(window, 'chat-write-done')

    await send(window, 'Thanks')
    await window.getByRole('button', { name: 'Restart session' }).waitFor()
    await shot(window, 'chat-agent-stopped')

    await agent.script([{ type: 'say', text: 'I am back. Your note **Renew the passport** is still there.' }, { type: 'end' }])
    await window.getByRole('button', { name: 'Restart session' }).click()
    await send(window, 'Are you back?')
    await window.getByText('I am back.').waitFor()
    await window.getByRole('button', { name: 'Send' }).waitFor()
    await shot(window, 'chat-agent-restarted')
  })

  test('local server screenshots', async ({ window, agent }) => {
    const server = {
      name: 'Reading list',
      description: 'Keeps the books that you want to read.',
      tools: [{ name: 'list_books', description: 'Lists the books.', inputSchema: { type: 'object' }, readOnly: true }],
      code: `const books = []\nultra.addTool('list_books', () => ({ books }))`
    }
    await agent.script([
      { type: 'callTool', server: 'ultra', tool: 'server_create', arguments: { ...server, code: `import books from 'books'` } },
      { type: 'callTool', server: 'ultra', tool: 'server_create', arguments: server },
      {
        type: 'say',
        text: 'I stored the local server **Reading list** with one tool, `list_books`. It runs only after your approval. This version of the app has no screen for the approval yet, so the tool does not work now.'
      },
      { type: 'end' }
    ])
    await send(window, 'Make a tool that keeps my reading list')
    await window.getByText('I stored the local server').waitFor()
    await window.getByRole('button', { name: 'Send' }).waitFor()
    await shot(window, 'local-server-stored')
  })

  test('artifact screenshots', async ({ electronApp, window, agent, startMcpServer }) => {
    const notes = await startMcpServer({
      name: 'notes',
      title: 'Notes',
      tools: noteTools([
        { id: 1, title: 'Buy milk', body: 'Two litres, semi-skimmed' },
        { id: 2, title: 'Call the plumber', body: 'The kitchen tap drips' }
      ])
    })
    await approveAuthorizationInBrowser(electronApp)
    await addConnector(window, notes.mcpUrl)
    await window.getByRole('button', { name: 'Remove Notes' }).waitFor()

    await agent.script([
      { type: 'callTool', server: 'notes', tool: 'list_notes' },
      { type: 'callTool', server: 'ultra', tool: 'artifact_create', arguments: NOTES_BOARD },
      { type: 'say', text: 'I built **Notes board**. It lists your notes and has a form that adds a note.' },
      { type: 'end' }
    ])
    await send(window, 'Build me a board for my notes, with a form to add one')
    const panel = window.getByRole('complementary', { name: 'Artifact' })
    await panel.getByRole('button', { name: 'Allow', exact: true }).waitFor()
    await window.getByRole('button', { name: 'Send' }).waitFor()
    await shot(window, 'artifact-approval')

    await panel.getByRole('button', { name: 'Allow', exact: true }).click()
    const frame = panel.frameLocator('iframe')
    await frame.getByText('Call the plumber').waitFor()
    await shot(window, 'artifact-open')

    await frame.getByRole('textbox', { name: 'Title' }).fill('Renew the passport')
    await frame.getByRole('textbox', { name: 'Details' }).fill('Before March')
    await shot(window, 'artifact-form-filled')
    await pointerReaches(frame.getByRole('button', { name: 'Add note' }))
    await frame.getByRole('button', { name: 'Add note' }).click()
    await frame.getByText('Added “Renew the passport”').waitFor()
    await window.mouse.move(0, 0)
    await shot(window, 'artifact-write-result')

    await setAppearance(electronApp, window, 'dark')
    await shot(window, 'artifact-write-result-dark')
    await setAppearance(electronApp, window, 'light')

    await window.getByRole('button', { name: 'Hide sidebar' }).click()
    await window.getByRole('button', { name: 'Show sidebar' }).waitFor()
    await shot(window, 'artifact-sidebar-collapsed')
    await window.getByRole('button', { name: 'Show sidebar' }).click()

    // The agent changes the artifact: the tool that can change data needs a new approval.
    const [id] = await window.evaluate(async () => (await self.ultra.artifacts.list()).map((entry) => entry.id))
    await agent.script([
      { type: 'callTool', server: 'ultra', tool: 'artifact_update', arguments: { id, html: NOTES_BOARD.html.replace('<h1>Notes</h1>', '<h1>My notes</h1>') } },
      { type: 'say', text: 'I changed the heading to **My notes**.' },
      { type: 'end' }
    ])
    await sidebarOf(window).getByRole('button', { name: 'New session', exact: true }).click()
    await send(window, 'Change the heading to My notes')
    await panel.getByRole('heading', { name: 'This artifact changed. Allow it again?' }).waitFor()
    await window.getByRole('button', { name: 'Send' }).waitFor()
    await window.mouse.move(0, 0)
    await shot(window, 'artifact-approval-changed')
  })

  test('task triage screenshots', async ({ electronApp, window, agent, startMcpServer }) => {
    const tasks = await startMcpServer({ name: 'tasks', title: 'Tasks', tools: taskTools(sampleTasks()) })
    await approveAuthorizationInBrowser(electronApp)
    await addConnector(window, tasks.mcpUrl)
    await window.getByRole('button', { name: 'Remove Tasks' }).waitFor()
    await agent.script([
      { type: 'callTool', server: 'tasks', tool: 'list_tasks' },
      { type: 'callTool', server: 'ultra', tool: 'artifact_create', arguments: TASK_TRIAGE },
      { type: 'say', text: 'I built **Task triage**. Change a status in the table and it saves to Tasks.' },
      { type: 'end' }
    ])
    await send(window, 'Give me a table of my tasks where I can change the status')
    const panel = window.getByRole('complementary', { name: 'Artifact' })
    await panel.getByRole('button', { name: 'Allow', exact: true }).click()
    const frame = panel.frameLocator('iframe')
    await frame.getByRole('combobox', { name: 'Status of Order name badges' }).selectOption('done')
    await frame.getByText('2 open · 3 done').waitFor()
    await window.getByRole('button', { name: 'Send' }).waitFor()
    await shot(window, 'artifact-task-triage')
    await setAppearance(electronApp, window, 'dark')
    await shot(window, 'artifact-task-triage-dark')
  })
})
