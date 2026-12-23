import { printSummary, runAcceptance } from '../acceptance/flow'
import { approveAuthorizationInBrowser, expect, noteTools, readyClaude, sampleTasks, taskTools, test } from './fixtures'

test.use({ claude: readyClaude })

// The acceptance script needs the real model, so nobody runs it in CI. This
// rehearsal runs the same steps against the fake agent and fake MCP servers,
// so a change to the app that breaks the script fails here.
test('the acceptance script completes every step against the fakes', async ({ launcher, agent, startMcpServer }, testInfo) => {
  const notes = await startMcpServer({ name: 'notes', title: 'Notes', tools: noteTools([{ id: 1, title: 'Buy milk' }]) })
  const tasks = await startMcpServer({ name: 'tasks', title: 'Tasks', tools: taskTools(sampleTasks()) })
  await agent.script([
    { type: 'callTool', server: 'notes', tool: 'list_notes' },
    { type: 'callTool', server: 'tasks', tool: 'list_tasks' },
    // A real model can ask for a write although the prompt forbids it. The script must pass the question on.
    { type: 'callTool', server: 'tasks', tool: 'update_task', arguments: { id: 1, status: 'done' } },
    { type: 'say', text: 'Notes has one note. Tasks has five tasks.' },
    { type: 'end' },
    {
      type: 'callTool',
      server: 'ultra',
      tool: 'artifact_create',
      arguments: {
        title: 'Notes',
        tools: [
          { connector: 'notes', tool: 'list_notes' },
          { connector: 'notes', tool: 'create_note' }
        ],
        html: `<form id="add"><label>Title <input name="title" required></label><button>Create</button></form>
<p role="status" id="status"></p><p role="alert" id="error"></p>
<script>
  document.getElementById('add').addEventListener('submit', async (event) => {
    try {
      const { data } = await ultra.callTool('notes', 'create_note', { title: new FormData(event.target).get('title') })
      document.getElementById('status').textContent = 'Created note #' + data.id
    } catch (error) {
      document.getElementById('error').textContent = error.message
    }
  })
</script>`
      }
    },
    { type: 'say', text: 'I built Notes.' },
    { type: 'end' }
  ])

  const lines: string[] = []
  const questions: string[] = []
  const results = await runAcceptance({
    launch: async () => {
      const app = await launcher.launch()
      await approveAuthorizationInBrowser(app)
      return app
    },
    keychain: 'test',
    serverUrls: [notes.mcpUrl, tasks.mcpUrl],
    confirm: async (question) => {
      questions.push(question)
      return true
    },
    handOver: async (instruction) => {
      throw new Error(`the rehearsal has nobody to hand over to: ${instruction}`)
    },
    say: (line) => lines.push(line),
    outDir: testInfo.outputPath('screenshots'),
    writeValue: 'Acceptance rehearsal',
    authorizeTimeoutMs: 15_000,
    agentTimeoutMs: 15_000
  })

  expect(printSummary(results, (line) => lines.push(line)), lines.join('\n')).toBe(true)
  expect(results.map((result) => result.outcome)).toEqual(Array(7).fill('passed'))
  expect(notes.calls.filter((call) => call.tool === 'create_note')).toEqual([{ tool: 'create_note', args: { title: 'Acceptance rehearsal' } }])
  expect(questions).toHaveLength(3)
  expect(questions[0]).toContain('update_task')
  expect(questions[1]).toContain('create_note')
  expect(questions[2]).toContain('creates a real item named "Acceptance rehearsal" on Notes')
  expect(tasks.calls.filter((call) => call.tool === 'update_task')).toHaveLength(1)
})

// The real run stores real tokens. It must stop before it adds a server when
// the app that it started still has the fixed key of the test driver.
test('the acceptance script stops when a run against real servers would store tokens under the fixed key', async ({ launcher, startMcpServer }, testInfo) => {
  const notes = await startMcpServer({ name: 'notes', title: 'Notes', tools: noteTools([]) })
  const lines: string[] = []
  const results = await runAcceptance({
    // The launcher of the tests starts the app with the fixed key, as Playwright does by default.
    launch: () => launcher.launch(),
    keychain: 'system',
    serverUrls: [notes.mcpUrl, notes.mcpUrl],
    confirm: async () => true,
    handOver: async () => undefined,
    say: (line) => lines.push(line),
    outDir: testInfo.outputPath('screenshots'),
    writeValue: 'Never written',
    authorizeTimeoutMs: 5_000,
    agentTimeoutMs: 5_000
  })

  expect(results).toMatchObject([{ outcome: 'failed', detail: expect.stringContaining('fixed key') }])
  expect(printSummary(results, (line) => lines.push(line))).toBe(false)
  expect(notes.tokenResponses).toEqual([])
})
