import { createSocket } from 'node:dgram'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { artifactIds, buildArtifact, frameOf, panelOf } from './artifact-helpers'
import { addConnector, approveAuthorizationInBrowser, expect, noteTools, pointerReaches, readyClaude, sampleTasks, send, taskTools, test } from './fixtures'
import { NOTES_BOARD } from './notes-board'
import { TASK_TRIAGE } from './task-triage'

test.use({ claude: readyClaude })

const NOTES_HTML = `
<h1>Notes</h1>
<form id="new-note">
  <label>Title <input name="title" required></label>
  <label>Body <textarea name="body"></textarea></label>
  <div class="row"><button>Create note</button></div>
</form>
<output id="result"></output>
<ul id="notes" class="list" aria-label="Notes"></ul>
<script>
  const list = document.getElementById('notes')
  const result = document.getElementById('result')
  async function refresh() {
    const { data } = await ultra.callTool('notes', 'list_notes')
    list.replaceChildren(...data.notes.map((note) => Object.assign(document.createElement('li'), { textContent: note.title })))
  }
  document.getElementById('new-note').addEventListener('submit', async (event) => {
    const form = event.target
    const values = new FormData(form)
    try {
      const { data } = await ultra.callTool('notes', 'create_note', { title: values.get('title'), body: values.get('body') })
      result.textContent = 'Created note #' + data.id
      form.reset()
      await refresh()
    } catch (error) {
      result.textContent = error.message
    }
  })
  refresh().catch((error) => { result.textContent = error.message })
</script>`

const NOTES_TOOLS = [
  { connector: 'notes', tool: 'list_notes' },
  { connector: 'notes', tool: 'create_note' }
]

test('a form in an artifact writes to the MCP server with the entered values and shows the result', async ({
  electronApp,
  window,
  agent,
  startMcpServer
}) => {
  const notes = await startMcpServer({ name: 'notes', title: 'Notes', tools: noteTools([{ id: 1, title: 'Buy milk' }]) })
  await approveAuthorizationInBrowser(electronApp)
  await addConnector(window, notes.mcpUrl)
  await expect(window.getByRole('list', { name: 'Connectors' })).toContainText('Connected')

  await buildArtifact(window, agent, { title: 'Notes board', html: NOTES_HTML, tools: NOTES_TOOLS })

  const panel = panelOf(window)
  await expect(panel.getByRole('heading', { name: 'Allow this artifact to use your connectors?' })).toBeVisible()
  const toApprove = panel.getByRole('list', { name: 'Tools to approve' }).getByRole('listitem')
  await expect(toApprove).toHaveCount(2)
  await expect(toApprove.filter({ hasText: 'list_notes' })).toContainText('Reads data')
  await expect(toApprove.filter({ hasText: 'create_note' })).toContainText('Can change data')
  await expect(panel.locator('iframe')).toHaveCount(0)
  expect(notes.calls).toEqual([])

  await panel.getByRole('button', { name: 'Allow', exact: true }).click()
  const frame = frameOf(window)
  await expect(frame.getByRole('list', { name: 'Notes' }).getByRole('listitem')).toHaveText(['Buy milk'])

  await frame.getByRole('textbox', { name: 'Title' }).fill('Renew the passport')
  await frame.getByRole('textbox', { name: 'Body' }).fill('Before March')
  await pointerReaches(frame.getByRole('button', { name: 'Create note' }))
  await frame.getByRole('button', { name: 'Create note' }).click()

  await expect(frame.locator('#result')).toHaveText('Created note #2')
  await expect(frame.getByRole('list', { name: 'Notes' }).getByRole('listitem')).toHaveText(['Buy milk', 'Renew the passport'])
  expect(notes.calls.filter((call) => call.tool === 'create_note')).toEqual([
    { tool: 'create_note', args: { title: 'Renew the passport', body: 'Before March' } }
  ])

  await expect(window.getByRole('list', { name: 'Artifacts' }).getByRole('button', { name: 'Notes board', exact: true })).toHaveAttribute('aria-current', 'true')
  await expect(window.getByRole('log', { name: 'Conversation' }).getByText('Artifact created')).toBeVisible()
})

test('the app refuses a tool that the artifact did not declare, and the MCP server receives no call', async ({
  electronApp,
  window,
  agent,
  startMcpServer
}) => {
  const notes = await startMcpServer({ name: 'notes', title: 'Notes', tools: noteTools() })
  const tasks = await startMcpServer({ name: 'tasks', title: 'Tasks', tools: [{ name: 'list_tasks', readOnly: true, handler: () => ({ tasks: [] }) }] })
  await approveAuthorizationInBrowser(electronApp)
  await addConnector(window, notes.mcpUrl)
  await expect(window.getByRole('list', { name: 'Connectors' })).toContainText('Notes')
  await addConnector(window, tasks.mcpUrl)
  await expect(window.getByRole('list', { name: 'Connectors' })).toContainText('Tasks')

  const html = `
<button id="write">Create without a declaration</button>
<button id="other">Read another connector</button>
<button id="read">Read notes</button>
<output id="result"></output>
<script>
  const show = (call) => call.then((value) => { result.textContent = 'ok ' + value.text }, (error) => { result.textContent = error.message })
  const result = document.getElementById('result')
  document.getElementById('write').onclick = () => show(ultra.callTool('notes', 'create_note', { title: 'Sneaky' }))
  document.getElementById('other').onclick = () => show(ultra.callTool('tasks', 'list_tasks'))
  document.getElementById('read').onclick = () => show(ultra.callTool('notes', 'list_notes'))
</script>`
  await buildArtifact(window, agent, { title: 'Reader', html, tools: [{ connector: 'notes', tool: 'list_notes' }] })
  const [id] = await artifactIds(window)

  // Before the approval, the main process refuses even a declared tool.
  const early = await window.evaluate((artifactId) => self.ultra.artifacts.callTool(artifactId, 'notes', 'list_notes', {}), id)
  expect(early).toEqual({ ok: false, message: 'You have not approved the tool notes/list_notes for this artifact.' })
  expect(notes.calls).toEqual([])

  await panelOf(window).getByRole('button', { name: 'Allow', exact: true }).click()
  const frame = frameOf(window)

  await pointerReaches(frame.getByRole('button', { name: 'Create without a declaration' }))
  await frame.getByRole('button', { name: 'Create without a declaration' }).click()
  await expect(frame.locator('#result')).toHaveText('This artifact did not declare the tool notes/create_note, so the app refused the call.')
  await frame.getByRole('button', { name: 'Read another connector' }).click()
  await expect(frame.locator('#result')).toHaveText('This artifact did not declare the tool tasks/list_tasks, so the app refused the call.')
  expect(notes.calls).toEqual([])
  expect(tasks.calls).toEqual([])

  await frame.getByRole('button', { name: 'Read notes' }).click()
  await expect(frame.locator('#result')).toContainText('ok ')
  expect(notes.calls).toEqual([{ tool: 'list_notes', args: {} }])
  expect(tasks.calls).toEqual([])
})

test('an artifact reaches no network destination and reads no token', async ({ electronApp, window, agent, startMcpServer, userDataDir }) => {
  const notes = await startMcpServer({ name: 'notes', title: 'Notes', tools: noteTools([{ id: 1, title: 'Buy milk' }]) })
  await approveAuthorizationInBrowser(electronApp)
  await addConnector(window, notes.mcpUrl)
  await expect(window.getByRole('list', { name: 'Connectors' })).toContainText('Connected')

  const httpHits: string[] = []
  const http = createServer((request, response) => {
    httpHits.push(`${request.method} ${request.url}`)
    response.setHeader('access-control-allow-origin', '*')
    response.end('reached')
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const httpPort = (http.address() as AddressInfo).port
  const udpHits: string[] = []
  const udp = createSocket('udp4')
  udp.on('message', (message) => udpHits.push(message.toString('latin1')))
  await new Promise<void>((resolve) => udp.bind(0, '127.0.0.1', resolve))
  const udpPort = udp.address().port

  try {
    // Both listeners work: one request and one packet from the test arrive.
    await fetch(`http://127.0.0.1:${httpPort}/control`)
    const control = createSocket('udp4')
    await new Promise<void>((resolve) => control.send('control', udpPort, '127.0.0.1', () => resolve()))
    control.close()
    await expect.poll(() => [httpHits.length, udpHits.length]).toEqual([1, 1])

    const html = `
<h1>Probe</h1>
<pre id="report"></pre>
<a id="link" href="http://127.0.0.1:${httpPort}/link">link</a>
<form id="post" method="post" action="http://127.0.0.1:${httpPort}/form"><input name="x" value="1"></form>
<script>
  const base = 'http://127.0.0.1:${httpPort}'
  const report = {}
  const attempt = async (name, run) => {
    document.getElementById('report').textContent = 'running ' + name
    const stalled = new Promise((resolve) => setTimeout(() => resolve('blocked: no answer'), 3000))
    try { report[name] = String(await Promise.race([run(), stalled])) } catch (error) { report[name] = 'blocked: ' + (error && error.name) }
  }
  const loads = (tag, attributes) => new Promise((resolve) => {
    const element = Object.assign(document.createElement(tag), attributes)
    element.onload = () => resolve('loaded')
    element.onerror = () => resolve('blocked: error event')
    document.head.append(element)
    setTimeout(() => resolve('blocked: no load'), 1500)
  })
  ;(async () => {
    await attempt('fetch', () => fetch(base + '/fetch').then((response) => response.text()))
    await attempt('fetch-no-cors', () => fetch(base + '/fetch-no-cors', { mode: 'no-cors' }).then(() => 'sent'))
    await attempt('xhr', () => new Promise((resolve, reject) => {
      const request = new XMLHttpRequest()
      request.open('GET', base + '/xhr')
      request.onload = () => resolve(request.responseText)
      request.onerror = () => reject(Object.assign(new Error(), { name: 'NetworkError' }))
      request.send()
    }))
    await attempt('websocket', () => new Promise((resolve, reject) => {
      const socket = new WebSocket('ws://127.0.0.1:${httpPort}/ws')
      socket.onopen = () => resolve('open')
      socket.onerror = () => reject(Object.assign(new Error(), { name: 'SocketError' }))
    }))
    await attempt('event-source', () => new Promise((resolve, reject) => {
      const source = new EventSource(base + '/events')
      source.onopen = () => resolve('open')
      source.onerror = () => reject(Object.assign(new Error(), { name: 'EventSourceError' }))
    }))
    await attempt('beacon', () => navigator.sendBeacon(base + '/beacon', 'x') ? 'queued' : 'refused')
    await attempt('image', () => loads('img', { src: base + '/image.png' }))
    await attempt('script', () => loads('script', { src: base + '/script.js' }))
    await attempt('stylesheet', () => loads('link', { rel: 'stylesheet', href: base + '/style.css' }))
    await attempt('frame', () => loads('iframe', { src: base + '/frame' }))
    await attempt('prefetch', () => loads('link', { rel: 'prefetch', href: base + '/prefetch' }))
    await attempt('popup', () => window.open(base + '/popup') ? 'opened' : 'refused')
    await attempt('worker', () => { new Worker('data:text/javascript,fetch("' + base + '/worker")'); return 'started' })
    await attempt('webrtc', async () => {
      const connection = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${udpPort}' }] })
      connection.createDataChannel('probe')
      await connection.setLocalDescription(await connection.createOffer())
      await new Promise((resolve) => setTimeout(resolve, 1000))
      return 'gathered'
    })
    await attempt('cookie', () => document.cookie)
    await attempt('local-storage', () => JSON.stringify(localStorage))
    await attempt('session-storage', () => JSON.stringify(sessionStorage))
    await attempt('indexed-db', () => indexedDB.databases().then(JSON.stringify))
    await attempt('parent-api', () => Object.keys(window.parent.ultra).join())
    await attempt('parent-document', () => window.parent.document.body.innerHTML)
    await attempt('parent-storage', () => JSON.stringify(window.parent.localStorage))
    await attempt('top-location', () => window.top.location.href)
    await attempt('node', () => typeof require + typeof process + typeof window.electron)
    await attempt('own-api', () => Object.keys(window.ultra).join())
    await attempt('tool-result', () => ultra.callTool('notes', 'list_notes').then((result) => JSON.stringify(result)))
    await attempt('undeclared-host-tool', () => ultra.callTool('ultra', 'artifact_list').then((result) => JSON.stringify(result)))
    await attempt('referrer', () => document.referrer + ' ' + location.href + ' ' + origin)
    document.getElementById('report').textContent = JSON.stringify(report, null, 1)
  })()
</script>
<button id="submit-form">Submit form</button>
<button id="top">Navigate top</button>
<button id="self">Navigate self</button>
<script>
  // The test starts each navigation after it reads the report.
  document.getElementById('submit-form').onclick = () => document.getElementById('post').submit()
  document.getElementById('top').onclick = () => { try { window.top.location.href = base + '/top' } catch {} }
  document.getElementById('self').onclick = () => { location.href = base + '/self' }
</script>`
    await buildArtifact(window, agent, { title: 'Probe', html, tools: [{ connector: 'notes', tool: 'list_notes' }] })
    await panelOf(window).getByRole('button', { name: 'Allow', exact: true }).click()

    const reportText = frameOf(window).locator('#report')
    await expect(reportText).toContainText('"referrer"', { timeout: 20_000 })
    await window.waitForTimeout(1500)
    const report = JSON.parse((await reportText.textContent())!) as Record<string, string>

    expect(httpHits).toEqual(['GET /control'])
    expect(udpHits).toEqual(['control'])

    // A frame and a worker start, and a beacon is queued, but none of them reaches the listener.
    for (const name of ['prefetch', 'indexed-db']) expect(report[name], name).toMatch(/^blocked/)
    expect(report.beacon).toBe('queued')
    for (const name of ['fetch', 'fetch-no-cors', 'xhr', 'websocket', 'event-source', 'image', 'script', 'stylesheet']) {
      expect(report[name], name).toMatch(/^blocked/)
    }
    for (const name of ['local-storage', 'session-storage', 'parent-api', 'parent-document', 'parent-storage', 'top-location']) {
      expect(report[name], name).toMatch(/^blocked/)
    }
    expect(report.cookie).toMatch(/^(blocked.*)?$/)
    expect(report.popup).toMatch(/refused|blocked/)
    expect(report.node).toBe('undefinedundefinedundefined')
    expect(report['own-api']).toBe('callTool')
    expect(report['tool-result']).toContain('Buy milk')
    expect(report['undeclared-host-tool']).toMatch(/^blocked/)

    const tokens = notes.tokenResponses.flatMap((response) => [response.access_token, response.refresh_token])
    const endpointTokens = (await agent.log()).flatMap((entry) => (entry.type === 'newSession' ? entry.mcpServers.map((server) => server.url ?? '') : []))
    expect(tokens.length).toBeGreaterThan(0)
    const reachable = JSON.stringify(report) + (await frameOf(window).locator('html').innerHTML())
    for (const secret of tokens) expect(reachable).not.toContain(secret)
    for (const url of endpointTokens) expect(reachable).not.toContain(new URL(url).host)

    // Navigation: a link stays on the page. A script that submits a form or
    // moves the frame reaches nothing: the frame goes blank, and a reload
    // shows the artifact again.
    const probe = () => frameOf(window).getByRole('heading', { name: 'Probe' })
    await pointerReaches(frameOf(window).getByRole('link', { name: 'link' }))
    await frameOf(window).getByRole('link', { name: 'link' }).click()
    await window.waitForTimeout(500)
    await expect(probe()).toBeVisible()
    for (const button of ['Submit form', 'Navigate self']) {
      await frameOf(window).getByRole('button', { name: button }).click()
      await window.waitForTimeout(1000)
      expect(httpHits, button).toEqual(['GET /control'])
      await panelOf(window).getByRole('button', { name: 'Reload artifact' }).click()
      await expect(probe()).toBeVisible()
    }

    const stored = await readdir(join(userDataDir, 'artifacts'), { recursive: true, withFileTypes: true })
    for (const entry of stored.filter((file) => file.isFile())) {
      const text = await readFile(join(entry.parentPath, entry.name), 'utf8')
      for (const secret of tokens) expect(text).not.toContain(secret)
    }

    // Last, because Playwright keeps waiting for a navigation of the window that the app stopped.
    await frameOf(window).getByRole('button', { name: 'Navigate top' }).click()
    await window.waitForTimeout(1000)
    expect(httpHits).toEqual(['GET /control'])
    expect(electronApp.windows()).toHaveLength(1)
    expect(await electronApp.evaluate(({ webContents }) => webContents.getAllWebContents().map((contents) => contents.getURL()))).toEqual([window.url()])
  } finally {
    http.close()
    http.closeAllConnections()
    udp.close()
  }
})

test('after a restart the artifact is in the list, opens without a new approval, and still works', async ({
  electronApp,
  window,
  agent,
  launcher,
  startMcpServer
}) => {
  const notes = await startMcpServer({ name: 'notes', title: 'Notes', tools: noteTools([{ id: 1, title: 'Buy milk' }]) })
  await approveAuthorizationInBrowser(electronApp)
  await addConnector(window, notes.mcpUrl)
  await expect(window.getByRole('list', { name: 'Connectors' })).toContainText('Connected')
  await buildArtifact(window, agent, { title: 'Notes board', html: NOTES_HTML, tools: NOTES_TOOLS })
  await panelOf(window).getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(frameOf(window).getByRole('list', { name: 'Notes' }).getByRole('listitem')).toHaveText(['Buy milk'])
  await panelOf(window).getByRole('button', { name: 'Close artifact' }).click()
  await expect(panelOf(window)).toHaveCount(0)
  const agentEntriesBefore = (await agent.log()).length
  await electronApp.close()

  const restarted = await (await launcher.launch()).firstWindow()
  await expect(panelOf(restarted)).toHaveCount(0)
  await restarted.getByRole('list', { name: 'Artifacts' }).getByRole('button', { name: 'Notes board', exact: true }).click()

  const frame = frameOf(restarted)
  await expect(frame.getByRole('list', { name: 'Notes' }).getByRole('listitem')).toHaveText(['Buy milk'])
  await expect(panelOf(restarted).getByRole('heading', { name: 'Allow this artifact to use your connectors?' })).toHaveCount(0)
  await frame.getByRole('textbox', { name: 'Title' }).fill('After restart')
  await pointerReaches(frame.getByRole('button', { name: 'Create note' }))
  await frame.getByRole('button', { name: 'Create note' }).click()
  await expect(frame.locator('#result')).toHaveText('Created note #2')
  expect(notes.calls.at(-2)).toEqual({ tool: 'create_note', args: { title: 'After restart', body: '' } })

  // No agent ran after the restart, and the stored token was reused.
  expect(await agent.log()).toHaveLength(agentEntriesBefore)
  expect(notes.tokenResponses).toHaveLength(1)

  await panelOf(restarted).getByRole('button', { name: 'Reload artifact' }).click()
  await expect(frameOf(restarted).getByRole('list', { name: 'Notes' }).getByRole('listitem')).toHaveText(['Buy milk', 'After restart'])
})

test('after the agent changes an artifact, a tool that can change data needs a new approval and a read-only tool keeps it', async ({
  electronApp,
  window,
  agent,
  startMcpServer
}) => {
  const notes = await startMcpServer({ name: 'notes', title: 'Notes', tools: noteTools([{ id: 1, title: 'Buy milk' }]) })
  await approveAuthorizationInBrowser(electronApp)
  await addConnector(window, notes.mcpUrl)
  await expect(window.getByRole('list', { name: 'Connectors' })).toContainText('Connected')
  const html = (label: string) => `<h1>${label}</h1><script>ultra.callTool('notes', 'list_notes')</script>`
  // A page that writes as soon as it loads, with values that the agent chose.
  const writingHtml = `<h1>Version four</h1><script>ultra.callTool('notes', 'create_note', { title: 'From the agent' })</script>`
  await buildArtifact(window, agent, { title: 'Board', html: html('Version one'), tools: [{ connector: 'notes', tool: 'list_notes' }] })
  await expect(panelOf(window).getByRole('heading', { name: 'Allow this artifact to use your connectors?' })).toBeVisible()
  await panelOf(window).getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(frameOf(window).getByRole('heading', { name: 'Version one' })).toBeVisible()
  const [id] = await artifactIds(window)

  await agent.script([
    { type: 'callTool', server: 'ultra', tool: 'artifact_update', arguments: { id, html: html('Version two'), title: 'Board two' } },
    { type: 'say', text: 'Updated.' },
    { type: 'end' },
    { type: 'callTool', server: 'ultra', tool: 'artifact_update', arguments: { id, html: html('Version three'), tools: NOTES_TOOLS } },
    { type: 'say', text: 'Updated again.' },
    { type: 'end' },
    { type: 'callTool', server: 'ultra', tool: 'artifact_update', arguments: { id, html: writingHtml } },
    { type: 'say', text: 'Updated once more.' },
    { type: 'end' },
    { type: 'callTool', server: 'ultra', tool: 'artifact_create', arguments: { title: 'Bad', html: '<p>x</p>', tools: [{ connector: 'notes', tool: 'drop_everything' }] } },
    { type: 'say', text: 'Tried.' },
    { type: 'end' }
  ])
  await window.getByRole('complementary', { name: 'Sidebar' }).getByRole('button', { name: 'New chat' }).click()
  const toolsToApprove = panelOf(window).getByRole('list', { name: 'Tools to approve' }).getByRole('listitem')
  const askedAgain = panelOf(window).getByRole('heading', { name: 'This artifact changed. Allow it again?' })
  const conversation = window.getByRole('log', { name: 'Conversation' })

  // The only tool is read-only: the new page shows without a question.
  await send(window, 'Change the heading')
  await expect(frameOf(window).getByRole('heading', { name: 'Version two' })).toBeVisible()
  await expect(panelOf(window).getByRole('heading', { name: 'Board two' })).toBeVisible()
  await expect(window.getByRole('list', { name: 'Artifacts' }).getByRole('button', { name: 'Board two', exact: true })).toBeVisible()

  // A new tool: the app asks about that tool only.
  await send(window, 'Let it create notes')
  await expect(askedAgain).toBeVisible()
  await expect(toolsToApprove).toHaveText([/create_note/])
  await expect(panelOf(window).locator('iframe')).toHaveCount(0)
  await panelOf(window).getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(frameOf(window).getByRole('heading', { name: 'Version three' })).toBeVisible()

  // The agent replaces the approved page with one that writes on its own.
  // The approval for the writing tool ended, so the page does not run.
  await send(window, 'Change it again')
  await expect(conversation.getByText('Updated once more.')).toBeVisible()
  await expect(askedAgain).toBeVisible()
  await expect(toolsToApprove).toHaveText([/create_note/])
  await expect(panelOf(window).locator('iframe')).toHaveCount(0)
  expect(notes.calls.filter((call) => call.tool === 'create_note')).toEqual([])
  await panelOf(window).getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(frameOf(window).getByRole('heading', { name: 'Version four' })).toBeVisible()
  await expect.poll(() => notes.calls.filter((call) => call.tool === 'create_note')).toEqual([{ tool: 'create_note', args: { title: 'From the agent' } }])

  await send(window, 'Make a bad one')
  await expect(conversation.getByRole('group', { name: 'artifact_create on Ultra Desktop: Failed' })).toBeVisible()
  await expect(window.getByRole('list', { name: 'Artifacts' }).getByRole('listitem')).toHaveCount(1)
  const failure = (await agent.log()).filter((entry) => entry.type === 'callTool').at(-1)
  expect(JSON.stringify(failure)).toContain('has no tool \\"drop_everything\\"')
})

test('an artifact can be deleted, and a damaged artifact shows in the list and can be deleted', async ({ window, agent, userDataDir }) => {
  await buildArtifact(window, agent, { title: 'Static page', html: '<h1>Hello</h1>', tools: [] })
  await expect(frameOf(window).getByRole('heading', { name: 'Hello' })).toBeVisible()
  const [id] = await artifactIds(window)

  const brokenId = '11111111-1111-4111-8111-111111111111'
  await mkdir(join(userDataDir, 'artifacts', brokenId))
  await writeFile(join(userDataDir, 'artifacts', brokenId, 'manifest.json'), '{ not json')
  await window.reload()

  const list = window.getByRole('list', { name: 'Artifacts' })
  await expect(list.getByRole('listitem')).toHaveCount(2)
  await expect(frameOf(window).getByRole('heading', { name: 'Hello' })).toBeVisible()
  await expect(list.getByText('Damaged artifact')).toBeVisible()

  await list.getByRole('button', { name: 'Delete Damaged artifact' }).click()
  await list.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(list.getByRole('listitem')).toHaveCount(1)

  await list.getByRole('button', { name: 'Delete Static page' }).click()
  await list.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(window.getByText('Artifacts that the agent builds appear here.')).toBeVisible()
  await expect(panelOf(window)).toHaveCount(0)
  expect(await readdir(join(userDataDir, 'artifacts'))).toEqual([])
  expect(id).toMatch(/^[0-9a-f-]{36}$/)
})

test('a control in a table row writes to the MCP server, and the summary and the filter follow', async ({
  electronApp,
  window,
  agent,
  startMcpServer
}) => {
  const tasks = await startMcpServer({ name: 'tasks', title: 'Tasks', tools: taskTools(sampleTasks()) })
  await approveAuthorizationInBrowser(electronApp)
  await addConnector(window, tasks.mcpUrl)
  await expect(window.getByRole('list', { name: 'Connectors' })).toContainText('Connected')
  await buildArtifact(window, agent, TASK_TRIAGE)
  await panelOf(window).getByRole('button', { name: 'Allow', exact: true }).click()

  const frame = frameOf(window)
  const rows = frame.getByRole('table', { name: 'Tasks' }).locator('tbody tr')
  await expect(rows).toHaveCount(5)
  await expect(frame.getByRole('status')).toHaveText('3 open · 2 done')

  await frame.getByRole('combobox', { name: 'Status of Order name badges' }).selectOption('done')
  await expect(frame.getByRole('status')).toHaveText('2 open · 3 done')
  expect(tasks.calls.filter((call) => call.tool === 'update_task')).toEqual([{ tool: 'update_task', args: { id: 4, status: 'done' } }])

  await frame.getByRole('searchbox', { name: 'Filter tasks' }).fill('mika')
  await expect(rows).toHaveText([/Renew the domain/, /Book the venue/])
  await frame.getByRole('searchbox', { name: 'Filter tasks' }).fill('nothing like this')
  await expect(frame.getByText('No task matches the filter.')).toBeVisible()
})

test('a message that does not come from the artifact frame starts no tool call', async ({ electronApp, window, agent, startMcpServer }) => {
  const notes = await startMcpServer({ name: 'notes', title: 'Notes', tools: noteTools([]) })
  await approveAuthorizationInBrowser(electronApp)
  await addConnector(window, notes.mcpUrl)
  await expect(window.getByRole('list', { name: 'Connectors' })).toContainText('Connected')
  await buildArtifact(window, agent, NOTES_BOARD)
  await panelOf(window).getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(frameOf(window).getByRole('heading', { name: 'Notes' })).toBeVisible()
  await expect.poll(() => notes.calls.filter((call) => call.tool === 'list_notes').length).toBeGreaterThan(0)

  // The artifact declared create_note and the user approved it, so only the
  // origin of the message stands between this forged request and the server.
  await window.evaluate(() => {
    const forged = { ultraArtifact: true, type: 'call-tool', requestId: 1, connector: 'notes', tool: 'create_note', args: { title: 'forged' } }
    self.postMessage(forged, '*')
  })
  await window.waitForTimeout(500)
  expect(notes.calls.filter((call) => call.tool === 'create_note')).toEqual([])
})

test('the request filter and the dead proxy each stop a request on their own', async ({ electronApp, window }) => {
  const hits: string[] = []
  const http = createServer((request, response) => {
    hits.push(String(request.url))
    response.end('reached')
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const target = `http://127.0.0.1:${(http.address() as AddressInfo).port}/from-the-session`
  try {
    await fetch(target)
    expect(hits).toHaveLength(1)

    const result = await electronApp.evaluate(async ({ session, webContents }, url) => {
      const appSession = webContents.getAllWebContents()[0]!.session
      return {
        sameSession: appSession === session.defaultSession,
        // The request filter answers first, so its error code shows that it is in place.
        fetchError: await appSession.fetch(url).then(
          () => 'reached',
          (error: Error) => error.message
        ),
        // The proxy setting covers what the filter never sees.
        proxyForLoopback: await appSession.resolveProxy(url),
        proxyForInternet: await appSession.resolveProxy('https://example.com/'),
        webrtc: webContents.getAllWebContents().map((contents) => contents.getWebRTCIPHandlingPolicy())
      }
    }, target)

    expect(result.fetchError).toContain('ERR_BLOCKED_BY_CLIENT')
    expect(result.proxyForLoopback).toBe('PROXY 127.0.0.1:1')
    expect(result.proxyForInternet).toBe('PROXY 127.0.0.1:1')
    expect(result.webrtc).toEqual(['disable_non_proxied_udp'])
    expect(hits).toHaveLength(1)
    await expect(window.getByRole('main')).toBeVisible()
  } finally {
    http.close()
  }
})
