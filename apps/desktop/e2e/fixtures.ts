import { test as base, _electron as electron, expect as baseExpect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { fakeAgentCommand, readFakeAgentLog, type FakeAgentLogEntry, type FakeAgentScript } from '@ultra-desktop/agent-runner/testing'
import { startFakeMcpServer, type FakeMcpServer, type FakeTool } from '@ultra-desktop/mcp-gateway/testing'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brokenClaude, samples, writeFakeClaude, type FakeClaudeOutputs } from '../fixtures/fake-claude'

export { expect } from '@playwright/test'

const SYSTEM_PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin']

export const readyClaude: FakeClaudeOutputs = { version: samples.version, authStatus: samples.authStatusLoggedIn }

async function withTempDir(use: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'ultra-desktop-e2e-'))
  try {
    await use(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export interface FakeAgent {
  /** Replaces the script. A running agent keeps its old script: the next agent process reads the new one. */
  script(steps: FakeAgentScript): Promise<void>
  log(): Promise<FakeAgentLogEntry[]>
  /** The file that tells the app to run this agent in place of Claude Code. */
  readonly definitionPath: string
}

export interface AppLauncher {
  launch(): Promise<ElectronApplication>
  readonly output: string[]
}

export const test = base.extend<{
  claude: FakeClaudeOutputs
  userDataDir: string
  homeDir: string
  claudeBinDir: string
  agent: FakeAgent
  startMcpServer: (options: { name: string; title?: string; tools: FakeTool[]; requireAuth?: boolean }) => Promise<FakeMcpServer>
  launcher: AppLauncher
  electronApp: ElectronApplication
  window: Page
}>({
  claude: [brokenClaude, { option: true }],
  userDataDir: async ({}, use) => withTempDir(use),
  homeDir: async ({}, use) => withTempDir(use),
  claudeBinDir: async ({ claude }, use) =>
    withTempDir(async (dir) => {
      await writeFakeClaude(dir, claude)
      await use(dir)
    }),

  agent: async ({}, use) =>
    withTempDir(async (dir) => {
      const scriptPath = join(dir, 'script.json')
      const logPath = join(dir, 'agent.log')
      const definitionPath = join(dir, 'agent.json')
      await writeFile(scriptPath, '[]')
      await writeFile(logPath, '')
      await writeFile(definitionPath, JSON.stringify({ id: 'fake-agent', ...fakeAgentCommand({ scriptPath, logPath }) }))
      await use({
        script: (steps) => writeFile(scriptPath, JSON.stringify(steps)),
        log: () => readFakeAgentLog(logPath),
        definitionPath
      })
    }),

  startMcpServer: async ({}, use) => {
    const servers: FakeMcpServer[] = []
    await use(async (options) => {
      const server = await startFakeMcpServer(options)
      servers.push(server)
      return server
    })
    await Promise.all(servers.map((server) => server.close()))
  },

  launcher: async ({ userDataDir, homeDir, claudeBinDir, agent }, use) => {
    const apps: ElectronApplication[] = []
    const output: string[] = []
    await use({
      output,
      async launch() {
        const app = await electron.launch({
          args: ['.'],
          env: {
            ...process.env,
            HOME: homeDir,
            PATH: [claudeBinDir, ...SYSTEM_PATH].join(':'),
            ULTRA_USER_DATA_DIR: userDataDir,
            ULTRA_AGENT_DEFINITION: agent.definitionPath
          }
        })
        app.process().stdout?.on('data', (chunk: Buffer) => output.push(chunk.toString()))
        app.process().stderr?.on('data', (chunk: Buffer) => output.push(chunk.toString()))
        apps.push(app)
        return app
      }
    })
    await Promise.all(apps.map((app) => app.close().catch(() => undefined)))
  },

  electronApp: async ({ launcher }, use) => {
    await use(await launcher.launch())
  },

  window: async ({ electronApp }, use) => {
    await use(await electronApp.firstWindow())
  }
})

/** Stands in for the system browser: the fake authorization server redirects at once, so following the URL completes the flow. */
export async function approveAuthorizationInBrowser(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ shell }) => {
    shell.openExternal = async (url: string) => {
      const authorization = await fetch(url, { redirect: 'manual' })
      const location = authorization.headers.get('location')
      if (!location) throw new Error(`authorization endpoint answered ${authorization.status} without a redirect`)
      await (await fetch(location)).text()
    }
  })
}

/** Stands in for a browser tab that the user never finishes. */
export async function leaveAuthorizationPending(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => undefined
  })
}

export async function addConnector(window: Page, url: string): Promise<void> {
  await window.getByRole('button', { name: 'Add connector' }).click()
  await window.getByRole('textbox', { name: 'MCP server URL' }).fill(url)
  await window.getByRole('button', { name: 'Connect', exact: true }).click()
}

export async function send(window: Page, text: string): Promise<void> {
  await window.getByRole('textbox', { name: 'Message to the agent' }).fill(text)
  await window.getByRole('button', { name: 'Send' }).click()
}

export const noteTools = (notes: { id: number; title: string; body?: string }[] = []): FakeTool[] => [
  {
    name: 'list_notes',
    description: 'List all notes.',
    inputSchema: { type: 'object', properties: {} },
    readOnly: true,
    handler: () => ({ notes })
  },
  {
    name: 'create_note',
    description: 'Create a note.',
    inputSchema: { type: 'object', properties: { title: { type: 'string' }, body: { type: 'string' } }, required: ['title'] },
    readOnly: false,
    handler: ({ title, body }) => {
      const note = { id: notes.length + 1, title: String(title), ...(typeof body === 'string' && { body }) }
      notes.push(note)
      return note
    }
  }
]

/**
 * Waits until the mouse reaches an element inside an artifact frame. The frame
 * runs in its own process, and for a moment after it appears Chromium still
 * routes the pointer to the app page, so a click in that moment goes nowhere.
 */
export async function pointerReaches(target: Locator): Promise<void> {
  await baseExpect(async () => {
    await target.hover()
    baseExpect(await target.evaluate((element) => element.matches(':hover'))).toBe(true)
  }).toPass()
}

export interface FakeTask {
  id: number
  title: string
  status: 'open' | 'done'
  owner: string
}

export const taskTools = (tasks: FakeTask[]): FakeTool[] => [
  {
    name: 'list_tasks',
    description: 'List all tasks.',
    inputSchema: { type: 'object', properties: {} },
    readOnly: true,
    handler: () => ({ tasks })
  },
  {
    name: 'update_task',
    description: 'Set the status of a task.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'number' }, status: { type: 'string', enum: ['open', 'done'] } },
      required: ['id', 'status']
    },
    readOnly: false,
    handler: ({ id, status }) => {
      const task = tasks.find((candidate) => candidate.id === id)
      if (!task) throw new Error(`No task has the id ${String(id)}`)
      if (status !== 'open' && status !== 'done') throw new Error('status must be open or done')
      task.status = status
      return task
    }
  }
]

export const sampleTasks = (): FakeTask[] => [
  { id: 1, title: 'Renew the domain', status: 'open', owner: 'Mika' },
  { id: 2, title: 'Send the invoice to the printer', status: 'open', owner: 'Jonas' },
  { id: 3, title: 'Book the venue', status: 'done', owner: 'Mika' },
  { id: 4, title: 'Order name badges', status: 'open', owner: 'Aiko' },
  { id: 5, title: 'Confirm the caterer', status: 'done', owner: 'Jonas' }
]
