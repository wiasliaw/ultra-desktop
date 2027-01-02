import { test as base, _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test'
import { fakeAgentCommand, readFakeAgentLog, type FakeAgentLogEntry, type FakeAgentScript } from '@ultra-desktop/agent-runner/testing'
import { startFakeMcpServer, type FakeMcpServer, type FakeTool } from '@ultra-desktop/mcp-gateway/testing'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SCRIPTED_LAUNCH_ARGS } from '../acceptance/env'
import { openPage, openSession } from '../acceptance/flow'
import { brokenClaude, samples, writeFakeClaude, type FakeClaudeOutputs } from '../fixtures/fake-claude'

export { expect }
export { openPage, openSession, pointerReaches, sidebarOf } from '../acceptance/flow'

const SYSTEM_PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin']

// Every app that a test starts gets the environment of this process, so no app of a test run takes the front.
process.env.ULTRA_STAY_IN_BACKGROUND = '1'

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
  script(steps: FakeAgentScript['steps'], configOptions?: FakeAgentScript['configOptions']): Promise<void>
  log(): Promise<FakeAgentLogEntry[]>
  /** The file that tells the app to run this agent in place of Claude Code. */
  readonly definitionPath: string
}

export interface AppLauncher {
  launch(): Promise<ElectronApplication>
  /** Starts the app with the same folders and without a driver, and waits until it ends. Kills it after 15 seconds. */
  run(): Promise<{ readonly exitCode: number | null; readonly output: string }>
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
      await writeFile(scriptPath, JSON.stringify({ steps: [] } satisfies FakeAgentScript))
      await writeFile(logPath, '')
      await writeFile(definitionPath, JSON.stringify({ id: 'fake-agent', ...fakeAgentCommand({ scriptPath, logPath }) }))
      await use({
        script: (steps, configOptions) => writeFile(scriptPath, JSON.stringify({ configOptions, steps } satisfies FakeAgentScript)),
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
    const env = {
      ...process.env,
      HOME: homeDir,
      PATH: [claudeBinDir, ...SYSTEM_PATH].join(':'),
      ULTRA_USER_DATA_DIR: userDataDir,
      ULTRA_AGENT_DEFINITION: agent.definitionPath
    }
    await use({
      output,
      async launch() {
        const app = await electron.launch({ args: ['.', ...SCRIPTED_LAUNCH_ARGS], env })
        app.process().stdout?.on('data', (chunk: Buffer) => output.push(chunk.toString()))
        app.process().stderr?.on('data', (chunk: Buffer) => output.push(chunk.toString()))
        apps.push(app)
        return app
      },
      async run() {
        const executable = createRequire(import.meta.url)('electron') as string
        // Playwright gives the app the same two switches, so no test touches the keychain of the system.
        const child = spawn(executable, ['.', ...SCRIPTED_LAUNCH_ARGS, '--use-mock-keychain', '--password-store=basic'], { env, timeout: 15_000, killSignal: 'SIGKILL' })
        let output = ''
        for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => (output += chunk.toString()))
        const exitCode = await new Promise<number | null>((resolve, reject) => child.once('error', reject).once('close', resolve))
        return { exitCode, output }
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

/** Opens the Connectors page and asks to add the server at `url`. */
export async function addConnector(window: Page, url: string): Promise<void> {
  await openPage(window, 'Connectors')
  await window.getByRole('button', { name: 'Add connector' }).click()
  await window.getByRole('textbox', { name: 'MCP server URL' }).fill(url)
  await window.getByRole('button', { name: 'Connect', exact: true }).click()
}

/** Sends a message in the session. When a page is on the screen, it shows the session first. */
export async function send(window: Page, text: string): Promise<void> {
  const box = window.getByRole('textbox', { name: 'Message to the agent' })
  if (!(await box.isVisible())) await openSession(window)
  await box.fill(text)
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
