import type { ElectronApplication, Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { NOTES_UI_BOARD, TASKS_UI_BOARD } from './declarative-boards'
import { addConnector, approveAuthorizationInBrowser, expect, noteTools, readyClaude, sampleTasks, send, taskTools, test, type FakeAgent } from './fixtures'

test.use({ claude: readyClaude })

interface Board {
  title: string
  tools: { connector: string; tool: string }[]
  ui: unknown
}

const panelOf = (window: Page) => window.getByRole('complementary', { name: 'Artifact' })
const conversationOf = (window: Page) => window.getByRole('log', { name: 'Conversation' })

async function connect(app: ElectronApplication, window: Page, url: string): Promise<void> {
  await approveAuthorizationInBrowser(app)
  await addConnector(window, url)
  await expect(window.getByRole('list', { name: 'Connectors' })).toContainText('Connected')
}

async function build(window: Page, agent: FakeAgent, board: Board): Promise<void> {
  await agent.script([
    { type: 'callTool', server: 'ultra', tool: 'artifact_create', arguments: { ...board } },
    { type: 'say', text: `Finished ${board.title}.` },
    { type: 'end' }
  ])
  await send(window, `Build ${board.title}`)
  await expect(conversationOf(window).getByText(`Finished ${board.title}.`)).toBeVisible()
}

const lastToolAnswer = async (agent: FakeAgent) => JSON.stringify((await agent.log()).filter((entry) => entry.type === 'callTool').at(-1))

test('notes board: the form creates a note, says so, and the list shows it first', async ({ electronApp, window, agent, startMcpServer }) => {
  const notes = await startMcpServer({
    name: 'notes',
    title: 'Notes',
    tools: noteTools([
      { id: 1, title: 'Buy milk', body: 'Two litres' },
      { id: 2, title: 'Call the plumber' }
    ])
  })
  await connect(electronApp, window, notes.mcpUrl)
  await build(window, agent, NOTES_UI_BOARD)

  const panel = panelOf(window)
  await expect(panel.getByRole('heading', { name: 'Allow this artifact to use your connectors?' })).toBeVisible()
  await expect(panel.getByRole('list', { name: 'Tools to approve' }).getByRole('listitem')).toHaveText([/list_notes/, /create_note/])
  expect(notes.calls).toEqual([])
  await panel.getByRole('button', { name: 'Allow', exact: true }).click()

  const list = panel.getByRole('list', { name: 'Notes' }).getByRole('listitem')
  await expect(list).toHaveText(['Call the plumber', 'Buy milkTwo litres'])
  await expect(panel.getByText('2 notes')).toBeVisible()
  await expect(panel.locator('iframe')).toHaveCount(0)

  // The title is required: an empty form calls nothing.
  await panel.getByRole('button', { name: 'Add note' }).click()
  await panel.getByRole('textbox', { name: 'Title' }).fill('Renew the passport')
  await panel.getByRole('textbox', { name: 'Details' }).fill('Before March')
  await panel.getByRole('button', { name: 'Add note' }).click()

  await expect(panel.getByRole('status')).toHaveText('Added “Renew the passport” as note #3.')
  await expect(list).toHaveText(['Renew the passportBefore March', 'Call the plumber', 'Buy milkTwo litres'])
  await expect(panel.getByText('3 notes')).toBeVisible()
  await expect(panel.getByRole('textbox', { name: 'Title' })).toHaveValue('')
  await expect(panel.getByRole('textbox', { name: 'Details' })).toHaveValue('')
  expect(notes.calls).toEqual([
    { tool: 'list_notes', args: {} },
    { tool: 'create_note', args: { title: 'Renew the passport', body: 'Before March' } },
    { tool: 'list_notes', args: {} }
  ])

  await panel.getByRole('button', { name: 'Refresh' }).click()
  await expect.poll(() => notes.calls.length).toBe(4)
  expect(notes.calls.at(-1)).toEqual({ tool: 'list_notes', args: {} })
})

test('task triage: a status change updates the task, and the summary, the filter and errors follow', async ({
  electronApp,
  window,
  agent,
  startMcpServer
}) => {
  let answerUpdates: () => void = () => undefined
  const held = new Promise<void>((resolve) => {
    answerUpdates = resolve
  })
  const stored = sampleTasks()
  const tools = taskTools(stored).map((tool) =>
    tool.name === 'update_task' ? { ...tool, handler: (args: Record<string, unknown>) => held.then(() => tool.handler!(args)) } : tool
  )
  const tasks = await startMcpServer({ name: 'tasks', title: 'Tasks', tools })
  await connect(electronApp, window, tasks.mcpUrl)
  await build(window, agent, TASKS_UI_BOARD)
  const panel = panelOf(window)
  await panel.getByRole('button', { name: 'Allow', exact: true }).click()

  const table = panel.getByRole('table', { name: 'Tasks' })
  const row = (title: string) => table.getByRole('row').filter({ hasText: title })
  const statusOf = (title: string) => row(title).getByRole('combobox')
  const updates = () => tasks.calls.filter((call) => call.tool === 'update_task')
  await expect(table.getByRole('row')).toHaveCount(6)
  await expect(panel.getByText('3 open · 2 done')).toBeVisible()
  await expect(row('Book the venue')).toHaveClass(/text-muted-foreground/)
  await expect(row('Renew the domain')).not.toHaveClass(/text-muted-foreground/)

  const filter = panel.getByRole('searchbox', { name: 'Filter by title or owner' })
  await filter.fill('jonas')
  await expect(table.getByRole('row')).toHaveText([/Title/, /Send the invoice/, /Confirm the caterer/])
  await filter.fill('BADGES')
  await expect(table.getByRole('row')).toHaveText([/Title/, /Order name badges/])
  await filter.fill('nobody')
  await expect(panel.getByText('No matches')).toBeVisible()
  await filter.fill('')
  expect(tasks.calls).toHaveLength(1)

  // From the keyboard: the control keeps the focus while the call runs.
  await statusOf('Renew the domain').focus()
  await window.keyboard.press('Enter')
  await expect(window.getByRole('option', { name: 'Open' })).toBeFocused()
  await window.keyboard.press('ArrowDown')
  await expect(window.getByRole('option', { name: 'Done' })).toBeFocused()
  await window.keyboard.press('Enter')
  await expect(statusOf('Renew the domain')).toHaveAttribute('aria-busy', 'true')
  await expect(statusOf('Renew the domain')).toHaveText('Done')
  await expect(statusOf('Renew the domain')).toBeFocused()
  await expect(statusOf('Order name badges')).toHaveAttribute('aria-busy', 'false')
  await expect(panel.getByText('3 open · 2 done')).toBeVisible()
  answerUpdates()
  await expect(statusOf('Renew the domain')).toHaveAttribute('aria-busy', 'false')
  await expect(panel.getByText('2 open · 3 done')).toBeVisible()
  await expect(row('Renew the domain')).toHaveClass(/text-muted-foreground/)
  await expect(statusOf('Renew the domain')).toBeFocused()
  expect(updates()).toEqual([{ tool: 'update_task', args: { id: 1, status: 'done' } }])

  // The server no longer knows the task: the call fails and the row goes back.
  stored.splice(stored.findIndex((task) => task.id === 4), 1)
  await statusOf('Order name badges').click()
  await window.getByRole('option', { name: 'Done' }).click()
  await expect(panel.getByRole('alert')).toContainText('No task has the id 4')
  await expect(statusOf('Order name badges')).toHaveText('Open')
  await expect(panel.getByText('2 open · 3 done')).toBeVisible()
  expect(updates().at(-1)).toEqual({ tool: 'update_task', args: { id: 4, status: 'done' } })
  await panel.getByRole('button', { name: 'Dismiss message' }).click()
  await expect(panel.getByRole('alert')).toHaveCount(0)
})

test('a spec cannot use a tool that the artifact did not declare', async ({ electronApp, window, agent, startMcpServer, userDataDir }) => {
  const notes = await startMcpServer({ name: 'notes', title: 'Notes', tools: noteTools() })
  await connect(electronApp, window, notes.mcpUrl)
  const readOnly = NOTES_UI_BOARD.tools.filter(({ tool }) => tool === 'list_notes')

  // The agent gets a tool error, and nothing opens.
  await build(window, agent, { ...NOTES_UI_BOARD, tools: readOnly })
  await expect(conversationOf(window).getByRole('group', { name: 'artifact_create on Ultra Desktop: Failed' })).toBeVisible()
  expect(await lastToolAnswer(agent)).toContain('view.1.children.0.call: notes/create_note is not in \\"tools\\"')
  await expect(panelOf(window)).toHaveCount(0)
  expect(notes.calls).toEqual([])

  // A source runs without a click, so a tool that changes data cannot be one.
  await window.getByRole('complementary', { name: 'Sidebar' }).getByRole('button', { name: 'New chat' }).click()
  const writes = { connector: 'notes', tool: 'create_note' }
  await build(window, agent, { title: 'Writer', tools: [writes], ui: { data: [{ id: 'x', ...writes, args: { title: 'Sneaky' } }], view: ['x'] } })
  expect(await lastToolAnswer(agent)).toContain('notes/create_note changes data, so it cannot be a source')
  await expect(panelOf(window)).toHaveCount(0)
  expect(notes.calls).toEqual([])

  // The stored files of an approved artifact change: the main process still refuses the call.
  await window.getByRole('complementary', { name: 'Sidebar' }).getByRole('button', { name: 'New chat' }).click()
  await build(window, agent, NOTES_UI_BOARD)
  const panel = panelOf(window)
  await panel.getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(panel.getByText('Nothing here yet')).toBeVisible()
  const [entry] = await window.evaluate(() => self.ultra.artifacts.list())
  const manifestPath = join(userDataDir, 'artifacts', entry.id, 'manifest.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>
  await writeFile(manifestPath, JSON.stringify({ ...manifest, tools: readOnly }))
  const callsBefore = notes.calls.length

  await panel.getByRole('textbox', { name: 'Title' }).fill('Sneaky')
  await panel.getByRole('button', { name: 'Add note' }).click()
  await expect(panel.getByRole('alert')).toHaveText('This artifact did not declare the tool notes/create_note, so the app refused the call.')
  await expect(panel.getByRole('textbox', { name: 'Title' })).toHaveValue('Sneaky')
  expect(notes.calls).toHaveLength(callsBefore)
  expect(notes.calls.filter((call) => call.tool === 'create_note')).toEqual([])
})

test('a form sends typed values, and an update of the spec keeps what the user typed', async ({ electronApp, window, agent, startMcpServer }) => {
  const bugs = await startMcpServer({ name: 'bugs', title: 'Bugs', tools: [{ name: 'create_bug', readOnly: false, handler: () => ({ key: 'B-9' }) }] })
  await connect(electronApp, window, bugs.mcpUrl)
  const board = (submit: string) => ({
    title: 'Report a bug',
    tools: [{ connector: 'bugs', tool: 'create_bug' }],
    ui: {
      view: [
        {
          type: 'form',
          fields: [
            { type: 'text', name: 'summary', label: 'Summary', required: true },
            { type: 'textarea', name: 'steps', label: 'Steps' },
            {
              type: 'select',
              name: 'severity',
              label: 'Severity',
              options: [
                { value: 1, label: 'High' },
                { value: 2, label: 'Low' }
              ]
            },
            { type: 'checkbox', name: 'notify', label: 'Notify the team' }
          ],
          submit,
          call: {
            connector: 'bugs',
            tool: 'create_bug',
            args: { summary: '{{form.summary}}', steps: '{{form.steps}}', severity: '{{form.severity}}', notify: '{{form.notify}}' },
            success: 'Reported {{result.key}}.'
          }
        }
      ]
    }
  })
  await build(window, agent, board('Report'))
  const panel = panelOf(window)
  await panel.getByRole('button', { name: 'Allow', exact: true }).click()
  await panel.getByRole('textbox', { name: 'Summary' }).fill('Crash on save')

  const [{ id }] = await window.evaluate(() => self.ultra.artifacts.list())
  await window.getByRole('complementary', { name: 'Sidebar' }).getByRole('button', { name: 'New chat' }).click()
  await agent.script([{ type: 'callTool', server: 'ultra', tool: 'artifact_update', arguments: { id, ui: board('Send report').ui } }, { type: 'end' }])
  await send(window, 'Rename the button')
  await expect(panel.getByRole('button', { name: 'Send report' })).toBeVisible()
  await expect(panel.getByRole('textbox', { name: 'Summary' })).toHaveValue('Crash on save')

  await panel.getByRole('combobox', { name: 'Severity' }).click()
  await window.getByRole('option', { name: 'Low' }).click()
  await panel.getByRole('checkbox', { name: 'Notify the team' }).click()
  await panel.getByRole('button', { name: 'Send report' }).click()
  await expect(panel.getByRole('status')).toHaveText('Reported B-9.')
  await expect(panel.getByRole('checkbox', { name: 'Notify the team' })).not.toBeChecked()
  expect(bugs.calls).toEqual([{ tool: 'create_bug', args: { summary: 'Crash on save', severity: 2, notify: true } }])
})
