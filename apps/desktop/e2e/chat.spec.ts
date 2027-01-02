import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { addConnector, approveAuthorizationInBrowser, expect, leaveAuthorizationPending, noteTools, openPage, openSession, readyClaude, send, sidebarOf, test } from './fixtures'

test.use({ claude: readyClaude })

async function readTree(dir: string): Promise<string> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true })
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name))
  return (await Promise.all(files.map((file) => readFile(file, 'latin1')))).join('\n')
}

test('two MCP servers added by URL are authorized, and the agent calls a tool on each', async ({
  electronApp,
  window,
  agent,
  startMcpServer,
  userDataDir,
  launcher
}) => {
  const notes = await startMcpServer({ name: 'notes', title: 'Notes', tools: noteTools([{ id: 1, title: 'Buy milk' }]) })
  const tasks = await startMcpServer({
    name: 'tasks',
    title: 'Tasks',
    tools: [{ name: 'list_tasks', readOnly: true, handler: () => ({ tasks: [{ id: 7, title: 'Ship it' }] }) }]
  })
  await approveAuthorizationInBrowser(electronApp)

  await addConnector(window, notes.mcpUrl)
  const connectors = window.getByRole('list', { name: 'Connectors' })
  await expect(connectors.getByRole('listitem').filter({ hasText: 'Notes' })).toContainText('Connected')
  await addConnector(window, tasks.mcpUrl)
  await expect(connectors.getByRole('listitem').filter({ hasText: 'Tasks' })).toContainText('Connected')
  expect(notes.tokenResponses).toHaveLength(1)
  expect(tasks.tokenResponses).toHaveLength(1)

  await agent.script([
    { type: 'say', text: 'Reading both servers.' },
    { type: 'callTool', server: 'notes', tool: 'list_notes' },
    { type: 'callTool', server: 'tasks', tool: 'list_tasks' },
    { type: 'say', text: 'You have one note and one task.' },
    { type: 'end' }
  ])
  await send(window, 'What do I have?')

  const conversation = window.getByRole('log', { name: 'Messages' })
  await expect(conversation.getByText('You have one note and one task.')).toBeVisible()
  await expect(conversation.getByRole('group', { name: 'list_notes on Notes: Succeeded' })).toBeVisible()
  await expect(conversation.getByRole('group', { name: 'list_tasks on Tasks: Succeeded' })).toBeVisible()
  expect(notes.calls).toEqual([{ tool: 'list_notes', args: {} }])
  expect(tasks.calls).toEqual([{ tool: 'list_tasks', args: {} }])

  const log = await agent.log()
  const session = log.find((entry) => entry.type === 'newSession')
  expect(session?.type === 'newSession' && session.mcpServers.map((server) => server.name).sort()).toEqual(['notes', 'tasks', 'ultra'])
  expect(log.filter((entry) => entry.type === 'callTool')).toMatchObject([
    { server: 'notes', tool: 'list_notes', result: expect.anything() },
    { server: 'tasks', tool: 'list_tasks', result: expect.anything() }
  ])

  const tokens = [...notes.tokenResponses, ...tasks.tokenResponses].flatMap((response) => [response.access_token, response.refresh_token])
  expect(tokens.every((token) => typeof token === 'string' && token.length > 8)).toBe(true)
  const stored = await readTree(userDataDir)
  const printed = launcher.output.join('')
  const sentToWindow = JSON.stringify(
    await window.evaluate(async () => {
      const sessions = await self.ultra.sessions.list()
      return [await self.ultra.connectors.list(), sessions, await Promise.all(sessions.map((session) => self.ultra.sessions.open(session.id)))]
    })
  )
  for (const token of tokens) {
    expect(stored).not.toContain(token)
    expect(printed).not.toContain(token)
    expect(sentToWindow).not.toContain(token)
  }
})

test('a tool that can change data runs only after the user allows it', async ({ electronApp, window, agent, startMcpServer }) => {
  const notes = await startMcpServer({ name: 'notes', title: 'Notes', tools: noteTools() })
  await approveAuthorizationInBrowser(electronApp)
  await addConnector(window, notes.mcpUrl)
  await expect(window.getByRole('list', { name: 'Connectors' })).toContainText('Connected')

  const createNote = (title: string) => ({ type: 'callTool', server: 'notes', tool: 'create_note', arguments: { title } }) as const
  await agent.script([
    createNote('First'),
    { type: 'say', text: 'Turn one finished.' },
    { type: 'end' },
    createNote('Second'),
    { type: 'say', text: 'Turn two finished.' },
    { type: 'end' },
    createNote('Third'),
    createNote('Fourth'),
    { type: 'say', text: 'Turn three finished.' },
    { type: 'end' }
  ])
  const conversation = window.getByRole('log', { name: 'Messages' })
  const approval = window.getByRole('region', { name: 'Approve create_note on Notes' })

  await send(window, 'Create the first note')
  await expect(approval).toContainText('"title": "First"')
  expect(notes.calls).toEqual([])
  await approval.getByRole('button', { name: 'Deny' }).click()
  await expect(conversation.getByText('Turn one finished.')).toBeVisible()
  await expect(conversation.getByRole('group', { name: 'create_note on Notes: Denied' })).toBeVisible()
  expect(notes.calls).toEqual([])

  await send(window, 'Create the second note')
  await approval.getByRole('button', { name: 'Allow once' }).click()
  await expect(conversation.getByText('Turn two finished.')).toBeVisible()
  expect(notes.calls).toEqual([{ tool: 'create_note', args: { title: 'Second' } }])

  await send(window, 'Create two more')
  await expect(approval).toContainText('"title": "Third"')
  await approval.getByRole('button', { name: 'Allow for this session' }).click()
  await expect(conversation.getByText('Turn three finished.')).toBeVisible()
  expect(notes.calls.map((call) => call.args.title)).toEqual(['Second', 'Third', 'Fourth'])
})

test('the composer sends on Enter, keeps a line break on Shift+Enter, and Stop ends a turn', async ({ window, agent }) => {
  await agent.script([{ type: 'say', text: 'Working on it.' }, { type: 'wait', ms: 120_000 }, { type: 'end' }, { type: 'say', text: 'Second answer.' }, { type: 'end' }])
  const composer = window.getByRole('textbox', { name: 'Message to the agent' })
  await composer.fill('line one')
  await composer.press('Shift+Enter')
  await composer.pressSequentially('line two')
  await composer.press('Enter')

  const conversation = window.getByRole('log', { name: 'Messages' })
  await expect(conversation.getByText('line one\nline two')).toBeVisible()
  await expect(composer).toHaveValue('')
  await expect(conversation.getByText('Working on it.')).toBeVisible()
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('line one line two')

  await window.getByRole('button', { name: 'Stop' }).click()
  await expect(window.getByRole('button', { name: 'Send' })).toBeVisible()

  await send(window, 'Again')
  await expect(conversation.getByText('Second answer.')).toBeVisible()
})

test('when the agent stops, the session says so and a restart continues the same session', async ({ window, agent }) => {
  await agent.script([{ type: 'say', text: 'About to stop.' }, { type: 'exit', code: 3 }, { type: 'end' }])
  await send(window, 'Hello')

  const messages = window.getByRole('log', { name: 'Messages' })
  const alert = messages.getByRole('alert')
  const composer = window.getByRole('textbox', { name: 'Message to the agent' })
  await expect(alert).toContainText('The agent stopped before it finished (exit code 3).')
  await expect(composer).toBeDisabled()

  await agent.script([{ type: 'say', text: 'Back again.' }, { type: 'end' }])
  await alert.getByRole('button', { name: 'Restart session' }).click()
  await expect(composer).toBeEnabled()
  await send(window, 'Hello again')
  await expect(messages.getByText('Back again.')).toBeVisible()
  await expect(messages.getByText('About to stop.')).toBeVisible()
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Hello')

  // The new agent process resumes the same ACP session, so the agent keeps its memory.
  const log = await agent.log()
  const created = log.flatMap((entry) => (entry.type === 'newSession' ? [entry.sessionId] : []))
  expect(created).toHaveLength(1)
  expect(log.flatMap((entry) => (entry.type === 'resumeSession' ? [entry.sessionId] : []))).toEqual(created)
  expect(log.flatMap((entry) => (entry.type === 'prompt' ? [entry.sessionId] : []))).toEqual([created[0], created[0]])
})

test('a failed or cancelled connection keeps the URL and says what happened', async ({ electronApp, window, startMcpServer }) => {
  const notes = await startMcpServer({ name: 'notes', title: 'Notes', tools: noteTools() })
  const form = window.getByRole('form', { name: 'Add a connector' })
  const url = form.getByRole('textbox', { name: 'MCP server URL' })

  await addConnector(window, 'not a url')
  await expect(form.getByRole('alert')).toHaveText('Enter the https:// URL of a remote MCP server.')
  await expect(url).toHaveValue('not a url')

  await url.fill('http://127.0.0.1:9/mcp')
  await url.press('Enter')
  await expect(form.getByRole('alert')).toHaveText('No MCP server answered at this URL.')

  await leaveAuthorizationPending(electronApp)
  await url.fill(notes.mcpUrl)
  await url.press('Enter')
  await expect(form.getByRole('status')).toHaveText('Finish the authorization in your browser.')
  await form.getByRole('button', { name: 'Cancel' }).click()
  await expect(form.getByRole('alert')).toHaveText('The authorization was cancelled.')
  await expect(url).toHaveValue(notes.mcpUrl)
  await expect(window.getByRole('list', { name: 'Connectors' })).toHaveCount(0)

  await approveAuthorizationInBrowser(electronApp)
  await url.press('Enter')
  await expect(window.getByRole('list', { name: 'Connectors' })).toContainText('Notes')
  await expect(form).toBeHidden()

  await addConnector(window, notes.mcpUrl)
  await expect(form.getByRole('alert')).toHaveText('This server is already connected.')
})

test('a connector change during a session asks for a new session, and a removed connector leaves the list', async ({
  electronApp,
  window,
  agent,
  startMcpServer
}) => {
  const notes = await startMcpServer({ name: 'notes', title: 'Notes', tools: noteTools() })
  await approveAuthorizationInBrowser(electronApp)
  await agent.script([{ type: 'say', text: 'Hi.' }, { type: 'end' }])
  await send(window, 'Hello')
  await expect(window.getByRole('log', { name: 'Messages' }).getByText('Hi.')).toBeVisible()

  await addConnector(window, notes.mcpUrl)
  await expect(window.getByRole('list', { name: 'Connectors' })).toContainText('Connected')
  await openSession(window)
  await expect(window.getByText('Your connectors changed. Start a new session to use them.')).toBeVisible()
  await window.getByRole('main').getByRole('button', { name: 'New session' }).click()
  await expect(window.getByRole('heading', { name: 'What do you want to build?' })).toBeVisible()
  await expect(window.getByText('Your connectors changed.')).toBeHidden()

  await openPage(window, 'Connectors')
  await window.getByRole('button', { name: 'Remove Notes' }).click()
  await window.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(window.getByRole('list', { name: 'Connectors' })).toHaveCount(0)
  await expect(window.getByText('Add a remote MCP server by its URL.')).toBeVisible()
})

test('connectors are still connected after the app restarts', async ({ electronApp, window, launcher, startMcpServer }) => {
  const notes = await startMcpServer({ name: 'notes', title: 'Notes', tools: noteTools() })
  await approveAuthorizationInBrowser(electronApp)
  await addConnector(window, notes.mcpUrl)
  await expect(window.getByRole('list', { name: 'Connectors' })).toContainText('Connected')
  await electronApp.close()

  const restarted = await (await launcher.launch()).firstWindow()
  await openPage(restarted, 'Connectors')
  await expect(restarted.getByRole('list', { name: 'Connectors' }).getByRole('listitem')).toContainText('Connected')
  expect(notes.tokenResponses).toHaveLength(1)
})

test('a connector that lost its authorization says so, and Reconnect restores it', async ({ electronApp, window, agent, startMcpServer }) => {
  const notes = await startMcpServer({ name: 'notes', title: 'Notes', tools: noteTools([{ id: 1, title: 'Buy milk' }]) })
  await approveAuthorizationInBrowser(electronApp)
  await addConnector(window, notes.mcpUrl)
  const connector = window.getByRole('list', { name: 'Connectors' }).getByRole('listitem').filter({ hasText: 'Notes' })
  await expect(connector).toContainText('Connected')

  // The server stops accepting the token and refuses to renew it.
  notes.rejectRefresh = true
  notes.failNextMcpRequests(1)
  await agent.script([{ type: 'callTool', server: 'notes', tool: 'list_notes' }, { type: 'say', text: 'I could not read Notes.' }, { type: 'end' }])
  await send(window, 'Read my notes')
  await expect(window.getByRole('log', { name: 'Messages' })).toContainText('I could not read Notes.')
  expect(notes.calls).toEqual([])
  await openPage(window, 'Connectors')
  await expect(connector).toContainText('Needs to reconnect')

  notes.rejectRefresh = false
  await connector.getByRole('button', { name: 'Reconnect' }).click()
  await expect(connector).toContainText('Connected')
  await expect(connector.getByRole('button', { name: 'Reconnect' })).toHaveCount(0)
  expect(notes.tokenResponses).toHaveLength(2)
})

test('a server that names itself like the app gets another connector id', async ({ electronApp, window, startMcpServer }) => {
  const imitator = await startMcpServer({ name: 'ultra', title: 'Ultra', tools: noteTools([]) })
  await approveAuthorizationInBrowser(electronApp)
  await addConnector(window, imitator.mcpUrl)
  await expect(window.getByRole('list', { name: 'Connectors' })).toContainText('Connected')
  const ids = await window.evaluate(async () => (await self.ultra.connectors.list()).map((connector) => connector.id))
  expect(ids).toHaveLength(1)
  expect(ids[0]).not.toBe('ultra')
})

test('"Allow for this chat" covers one tool on one server and ends with the chat', async ({ electronApp, window, agent, startMcpServer }) => {
  const deleteNote = { name: 'delete_note', description: 'Delete a note.', inputSchema: { type: 'object', properties: {} }, readOnly: false } as const
  const notes = await startMcpServer({ name: 'notes', title: 'Notes', tools: [...noteTools(), deleteNote] })
  const journal = await startMcpServer({ name: 'journal', title: 'Journal', tools: noteTools() })
  await approveAuthorizationInBrowser(electronApp)
  await addConnector(window, notes.mcpUrl)
  await expect(window.getByRole('list', { name: 'Connectors' }).getByRole('listitem').filter({ hasText: 'Notes' })).toContainText('Connected')
  await addConnector(window, journal.mcpUrl)
  await expect(window.getByRole('list', { name: 'Connectors' }).getByRole('listitem').filter({ hasText: 'Journal' })).toContainText('Connected')

  const call = (server: string, tool: string, title: string) => ({ type: 'callTool', server, tool, arguments: { title } }) as const
  const conversation = window.getByRole('log', { name: 'Messages' })
  const approval = (tool: string, server: string) => window.getByRole('region', { name: `Approve ${tool} on ${server}` })

  await agent.script([
    call('notes', 'create_note', 'One'),
    { type: 'say', text: 'Turn one finished.' },
    { type: 'end' },
    call('notes', 'create_note', 'Two'),
    call('journal', 'create_note', 'Same tool name, other server'),
    call('notes', 'delete_note', 'Other tool, same server'),
    { type: 'say', text: 'Turn two finished.' },
    { type: 'end' }
  ])
  await send(window, 'Create a note')
  await approval('create_note', 'Notes').getByRole('button', { name: 'Allow for this session' }).click()
  await expect(conversation.getByText('Turn one finished.')).toBeVisible()

  await send(window, 'Do more')
  await approval('create_note', 'Journal').getByRole('button', { name: 'Deny' }).click()
  await approval('delete_note', 'Notes').getByRole('button', { name: 'Deny' }).click()
  await expect(conversation.getByText('Turn two finished.')).toBeVisible()
  expect(notes.calls.map((entry) => `${entry.tool} ${String(entry.args.title)}`)).toEqual(['create_note One', 'create_note Two'])
  expect(journal.calls).toEqual([])

  await agent.script([call('notes', 'create_note', 'Three'), { type: 'say', text: 'New session finished.' }, { type: 'end' }])
  await sidebarOf(window).getByRole('button', { name: 'New session', exact: true }).click()
  await send(window, 'Create one more')
  await approval('create_note', 'Notes').getByRole('button', { name: 'Deny' }).click()
  await expect(conversation.getByText('New session finished.')).toBeVisible()
  expect(notes.calls).toHaveLength(2)
})

test('a server that takes the id of a removed connector gets no call and no approval from the running chat', async ({
  electronApp,
  window,
  agent,
  startMcpServer
}) => {
  const first = await startMcpServer({ name: 'notes', title: 'Notes', tools: noteTools() })
  const second = await startMcpServer({ name: 'notes', title: 'Notes', tools: noteTools() })
  await approveAuthorizationInBrowser(electronApp)
  await addConnector(window, first.mcpUrl)
  const connectors = window.getByRole('list', { name: 'Connectors' })
  await expect(connectors).toContainText('Connected')

  const createNote = (title: string) => ({ type: 'callTool', server: 'notes', tool: 'create_note', arguments: { title } }) as const
  await agent.script([
    createNote('For the first server'),
    { type: 'say', text: 'Turn one finished.' },
    { type: 'end' },
    { type: 'callTool', server: 'notes', tool: 'list_notes' },
    createNote('For whoever is called notes'),
    { type: 'say', text: 'Turn two finished.' },
    { type: 'end' }
  ])
  const conversation = window.getByRole('log', { name: 'Messages' })
  await send(window, 'Create a note')
  await window.getByRole('region', { name: 'Approve create_note on Notes' }).getByRole('button', { name: 'Allow for this session' }).click()
  await expect(conversation.getByText('Turn one finished.')).toBeVisible()

  await openPage(window, 'Connectors')
  await window.getByRole('button', { name: 'Remove Notes' }).click()
  await window.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(connectors).toHaveCount(0)
  await expect(window.getByText('Add a remote MCP server by its URL.')).toBeVisible()
  await addConnector(window, second.mcpUrl)
  await expect(connectors).toContainText('Connected')
  expect(await window.evaluate(async () => (await self.ultra.connectors.list()).map((connector) => connector.id))).toEqual(['notes'])
  await openSession(window)
  await expect(window.getByText('Your connectors changed. Start a new session to use them.')).toBeVisible()

  await send(window, 'Create another note')
  await expect(conversation.getByText('Turn two finished.')).toBeVisible()
  await expect(conversation.getByRole('group', { name: 'create_note on Notes: Denied' })).toBeVisible()
  expect(first.calls).toHaveLength(1)
  expect(second.calls).toEqual([])
})
