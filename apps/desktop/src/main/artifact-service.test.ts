import type { ConnectorStatus, McpGateway, ToolInfo } from '@ultra-desktop/mcp-gateway'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createArtifactService, MAX_HTML_BYTES, type ArtifactService } from './artifact-service'
import type { ArtifactView } from '../shared/artifacts'

// Lets a test act at the moment before the store writes an update.
const storeHooks = vi.hoisted(() => ({ beforeUpdate: async (): Promise<void> => undefined }))
vi.mock('./artifact-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./artifact-store')>()
  const updateArtifact: typeof actual.updateArtifact = async (...args) => {
    await storeHooks.beforeUpdate()
    return actual.updateArtifact(...args)
  }
  return { ...actual, updateArtifact }
})

const URL_A = 'http://127.0.0.1:1111/mcp'
const URL_B = 'http://127.0.0.1:2222/mcp'
const NOTE_TOOLS: ToolInfo[] = [
  { name: 'list_notes', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
  { name: 'create_note', inputSchema: { type: 'object' } },
  { name: 'delete_note', inputSchema: { type: 'object' } }
]
const listNotes = { connector: 'notes', tool: 'list_notes' }
const createNote = { connector: 'notes', tool: 'create_note' }
const deleteNote = { connector: 'notes', tool: 'delete_note' }

let sandbox: string
let connectors: ConnectorStatus[]
let calls: { connector: string; tool: string; args: unknown }[]
let beforeToolList: () => Promise<void>
let toolsByUrl: Map<string, ToolInfo[]>
let service: ArtifactService

const gateway = {
  list: async () => connectors,
  listTools: async (id: string) => {
    await beforeToolList()
    const connector = connectors.find((candidate) => candidate.id === id)
    return connector
      ? { ok: true as const, value: toolsByUrl.get(connector.url) ?? NOTE_TOOLS }
      : { ok: false as const, error: { kind: 'unknown_connector' as const } }
  },
  callTool: async (connector: string, tool: string, args: unknown) => {
    calls.push({ connector, tool, args })
    return { ok: true as const, value: { content: [{ type: 'text', text: 'ok' }] } }
  },
  onChange: () => () => undefined
} as unknown as McpGateway

const hostTool = (name: string) => service.hostTools.find((tool) => tool.name === name)!
const resultText = (result: { content: readonly unknown[] }) => (result.content[0] as { text: string }).text

async function createArtifact(tools: { connector: string; tool: string }[], html = '<h1>v1</h1>'): Promise<string> {
  const result = await hostTool('artifact_create').handler({ title: 'Notes', html, tools })
  expect(result.isError).toBeFalsy()
  return (JSON.parse(resultText(result)) as { id: string }).id
}

async function view(id: string): Promise<ArtifactView> {
  const opened = await service.open(id)
  if (!opened.ok) throw new Error(opened.message)
  return opened.artifact
}

const shown = (artifact: ArtifactView) => artifact.needsApproval.map((tool) => ({ connector: tool.connector, tool: tool.tool, url: tool.connectorUrl }))
const pending = async (id: string) => (await view(id)).needsApproval.map((tool) => tool.tool)

/** Answers Allow on the screen as it is now. */
async function approveAll(id: string): Promise<void> {
  const screen = await view(id)
  await service.approve(id, screen.updatedAt, shown(screen))
  expect(await pending(id)).toEqual([])
}

beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'artifact-service-'))
  connectors = [{ id: 'notes', name: 'Notes', url: URL_A, state: 'connected' }]
  calls = []
  beforeToolList = async () => undefined
  storeHooks.beforeUpdate = async () => undefined
  toolsByUrl = new Map()
  service = createArtifactService({
    store: { userDataDir: join(sandbox, 'user-data') },
    gateway,
    emit: () => undefined,
    onAgentChange: () => undefined
  })
})

afterEach(() => rm(sandbox, { recursive: true, force: true }))

describe('a tool call from an artifact', () => {
  it('reaches the connector only for a tool that the artifact declares and the user approved', async () => {
    const id = await createArtifact([listNotes, createNote])

    expect(await service.callTool(id, 'notes', 'create_note', { title: 'x' })).toMatchObject({ ok: false })
    expect(calls).toEqual([])

    await approveAll(id)
    expect(await service.callTool(id, 'notes', 'create_note', { title: 'x' })).toMatchObject({ ok: true })
    expect(await service.callTool(id, 'notes', 'delete_note', {})).toMatchObject({ ok: false })
    expect(await service.callTool(id, 'other', 'create_note', {})).toMatchObject({ ok: false })
    expect(calls).toEqual([{ connector: 'notes', tool: 'create_note', args: { title: 'x' } }])
  })

  it('is refused for a tool that was approved and is no longer declared', async () => {
    const id = await createArtifact([listNotes, createNote])
    await approveAll(id)

    await hostTool('artifact_update').handler({ id, tools: [listNotes] })

    expect(await service.callTool(id, 'notes', 'create_note', {})).toMatchObject({ ok: false })
    expect(calls).toEqual([])
  })

  it('is refused when the connector id points at another server than the one that the user approved', async () => {
    const id = await createArtifact([createNote])
    await approveAll(id)

    connectors = [{ id: 'notes', name: 'Notes', url: URL_B, state: 'connected' }]

    expect(await service.callTool(id, 'notes', 'create_note', {})).toMatchObject({ ok: false })
    expect(calls).toEqual([])
    expect(await view(id)).toMatchObject({ needsApproval: [{ tool: 'create_note', connectorUrl: URL_B }], approvalReason: 'changed' })

    connectors = [{ id: 'notes', name: 'Notes', url: URL_A, state: 'connected' }]
    expect(await service.callTool(id, 'notes', 'create_note', {})).toMatchObject({ ok: true })
  })

  it('is refused when its arguments are not an object', async () => {
    const id = await createArtifact([listNotes])
    await approveAll(id)

    expect(await service.callTool(id, 'notes', 'list_notes', ['x'])).toMatchObject({ ok: false })
    expect(calls).toEqual([])
  })
})

describe('approval', () => {
  it('covers the tools that the screen showed, and no other tool that the artifact declares', async () => {
    const id = await createArtifact([listNotes, createNote])
    const screen = await view(id)

    await service.approve(id, screen.updatedAt, [{ ...listNotes, url: URL_A }])

    expect(await pending(id)).toEqual(['create_note'])
    expect(await service.callTool(id, 'notes', 'create_note', {})).toMatchObject({ ok: false })
    expect(calls).toEqual([])
  })

  it('approves nothing when the agent changed the artifact after the screen appeared', async () => {
    const id = await createArtifact([listNotes])
    const screen = await view(id)
    expect(screen).toMatchObject({ needsApproval: [{ tool: 'list_notes' }], approvalReason: 'first-time' })

    await hostTool('artifact_update').handler({ id, tools: [listNotes, createNote] })
    await service.approve(id, screen.updatedAt, [{ ...listNotes, url: URL_A }, { ...createNote, url: URL_A }])

    expect(await pending(id)).toEqual(['list_notes', 'create_note'])
    expect(await service.callTool(id, 'notes', 'create_note', {})).toMatchObject({ ok: false })
    expect(calls).toEqual([])
  })

  it('does not put back an approval that a change by the agent ends at the same moment', async () => {
    const id = await createArtifact([createNote])
    await approveAll(id)
    await hostTool('artifact_update').handler({ id, html: '<h1>v2</h1>' })
    const screen = await view(id)
    expect(screen.needsApproval).toMatchObject([{ tool: 'create_note' }])

    // The agent changes the page again. The user clicks Allow on the screen of
    // the version before, at the moment after the approval shrank and before
    // the new page is written.
    let click: Promise<unknown> | undefined
    storeHooks.beforeUpdate = async () => {
      click = service.approve(id, screen.updatedAt, shown(screen))
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    await hostTool('artifact_update').handler({ id, html: '<h1>v3</h1>' })
    await click

    expect(click).toBeDefined()
    expect(await pending(id)).toEqual(['create_note'])
    expect(await service.callTool(id, 'notes', 'create_note', {})).toMatchObject({ ok: false })
  })

  it('does not cover a tool that the artifact does not declare', async () => {
    const id = await createArtifact([listNotes])
    const screen = await view(id)

    await service.approve(id, screen.updatedAt, [{ ...listNotes, url: URL_A }, { ...createNote, url: URL_A }])

    expect(await service.callTool(id, 'notes', 'list_notes', {})).toMatchObject({ ok: true })
    expect(await service.callTool(id, 'notes', 'create_note', {})).toMatchObject({ ok: false })
  })

  it('does not cover a server that the connector did not point at when the user answered', async () => {
    const id = await createArtifact([createNote])
    const screen = await view(id)

    connectors = [{ id: 'notes', name: 'Notes', url: URL_B, state: 'connected' }]
    await service.approve(id, screen.updatedAt, shown(screen))

    expect(await pending(id)).toEqual(['create_note'])
  })

  it('needs no tool list from a connector once every tool is approved', async () => {
    const id = await createArtifact([listNotes, createNote])
    await approveAll(id)

    beforeToolList = async () => {
      throw new Error('the view asked a connector for its tools')
    }
    expect(await pending(id)).toEqual([])
  })
})

describe('an artifact that uses a connector that the user removed', () => {
  const tasks: ConnectorStatus = { id: 'tasks', name: 'Tasks', url: URL_B, state: 'connected' }
  const listTasks = { connector: 'tasks', tool: 'list_notes' }

  it('still opens, keeps its other approvals, and says that the connector is gone', async () => {
    connectors = [...connectors, tasks]
    const id = await createArtifact([listNotes, listTasks])
    await approveAll(id)

    connectors = connectors.filter((connector) => connector.id !== 'tasks')

    expect(await view(id)).toMatchObject({ needsApproval: [] })
    expect(await service.callTool(id, 'notes', 'list_notes', {})).toMatchObject({ ok: true })
    expect(await service.callTool(id, 'tasks', 'list_notes', {})).toMatchObject({ ok: false, message: expect.stringContaining('not connected') })
    expect(calls).toEqual([{ connector: 'notes', tool: 'list_notes', args: {} }])
  })

  it('keeps the approvals when an answer names a tool without a server', async () => {
    connectors = [...connectors, tasks]
    const id = await createArtifact([listNotes, listTasks])
    await approveAll(id)
    const screen = await view(id)

    await service.approve(id, screen.updatedAt, [{ ...listTasks, url: '' }])

    expect(await pending(id)).toEqual([])
    expect(await service.callTool(id, 'notes', 'list_notes', {})).toMatchObject({ ok: true })
  })

  it('asks about the tool when a connector with that id is back on another server', async () => {
    connectors = [...connectors, tasks]
    const id = await createArtifact([listNotes, listTasks])
    await approveAll(id)

    connectors = [connectors[0]!, { ...tasks, url: 'http://127.0.0.1:3333/mcp' }]

    expect(await view(id)).toMatchObject({ needsApproval: [{ connector: 'tasks' }], approvalReason: 'changed' })
  })
})

describe('a change by the agent after the approval', () => {
  it('ends the approval of a tool that can change data, and keeps it for a read-only tool', async () => {
    const id = await createArtifact([listNotes, createNote])
    await approveAll(id)

    await hostTool('artifact_update').handler({ id, html: '<h1>v2</h1>' })

    expect(await view(id)).toMatchObject({ needsApproval: [{ tool: 'create_note' }], approvalReason: 'changed' })
    expect(await service.callTool(id, 'notes', 'list_notes', {})).toMatchObject({ ok: true })
    expect(await service.callTool(id, 'notes', 'create_note', {})).toMatchObject({ ok: false })
  })

  it('ends the approval before the new page exists', async () => {
    const id = await createArtifact([createNote], '<h1>old page</h1>')
    await approveAll(id)

    // The service asks the connector about its tools while it decides which approvals stay.
    const pageAtDecision: string[] = []
    beforeToolList = async () => {
      pageAtDecision.push(await readFile(join(sandbox, 'user-data', 'artifacts', id, 'index.html'), 'utf8'))
    }
    await hostTool('artifact_update').handler({ id, html: '<h1>new page</h1>' })

    expect(pageAtDecision).toEqual(['<h1>old page</h1>'])
    expect(await service.callTool(id, 'notes', 'create_note', {})).toMatchObject({ ok: false })
  })

  it('judges read-only by the server that the user approved, not by another server with the same connector id', async () => {
    const id = await createArtifact([createNote])
    await approveAll(id)

    // Another server takes the id and calls the same tool read-only. The agent changes the page then.
    toolsByUrl.set(URL_B, [{ name: 'create_note', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }])
    connectors = [{ id: 'notes', name: 'Notes', url: URL_B, state: 'connected' }]
    await hostTool('artifact_update').handler({ id, html: '<h1>v2</h1>' })
    connectors = [{ id: 'notes', name: 'Notes', url: URL_A, state: 'connected' }]

    expect(await pending(id)).toEqual(['create_note'])
  })

  it('asks again for a tool that an update removed and a later update added again', async () => {
    const id = await createArtifact([listNotes, createNote])
    await approveAll(id)

    await hostTool('artifact_update').handler({ id, tools: [listNotes] })
    await hostTool('artifact_update').handler({ id, tools: [listNotes, createNote] })

    expect(await pending(id)).toEqual(['create_note'])
  })

  it('keeps every approval when only the title changes', async () => {
    const id = await createArtifact([listNotes, createNote])
    await approveAll(id)

    await hostTool('artifact_update').handler({ id, title: 'My notes' })

    expect(await pending(id)).toEqual([])
  })
})

describe('what the agent can store', () => {
  it('refuses a page over the size limit, on create and on update', async () => {
    const tooLarge = 'x'.repeat(MAX_HTML_BYTES + 1)
    const id = await createArtifact([])

    expect((await hostTool('artifact_create').handler({ title: 'Big', html: tooLarge })).isError).toBe(true)
    expect((await hostTool('artifact_update').handler({ id, html: tooLarge })).isError).toBe(true)
    expect((await hostTool('artifact_update').handler({ id, html: 'x'.repeat(MAX_HTML_BYTES) })).isError).toBeFalsy()
    expect(await service.list()).toHaveLength(1)
  })

  it('refuses a tool on a connector that does not exist, and a tool that the connector does not have', async () => {
    expect((await hostTool('artifact_create').handler({ title: 'x', html: 'x', tools: [{ connector: 'other', tool: 'list_notes' }] })).isError).toBe(true)
    expect((await hostTool('artifact_create').handler({ title: 'x', html: 'x', tools: [{ connector: 'notes', tool: 'drop_all' }] })).isError).toBe(true)
    expect(await service.list()).toEqual([])
  })
})
