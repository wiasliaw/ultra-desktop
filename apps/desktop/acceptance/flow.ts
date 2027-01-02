import { expect, type ElectronApplication, type FrameLocator, type Locator, type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

export interface AcceptanceOptions {
  /** Starts the app. Called twice: the second start proves that artifacts survive a restart. */
  launch(): Promise<ElectronApplication>
  /**
   * Where the app must keep tokens. A run against real servers says 'system':
   * the script stops when the app still has the fixed key of the test driver.
   */
  keychain: 'system' | 'test'
  /** The URLs of two different remote MCP servers. */
  serverUrls: readonly [string, string]
  /** Asks the person who runs the script to decide. Every real write waits for a yes. */
  confirm(question: string): Promise<boolean>
  /** Tells the person what to do in a place the script cannot reach, and waits until they say it is done. */
  handOver(instruction: string): Promise<void>
  say(line: string): void
  /** Where the screenshots go. */
  outDir: string
  /** The value that the script types into the artifact form. */
  writeValue: string
  /** How long the person has to finish one authorization in the browser. */
  authorizeTimeoutMs: number
  /** How long the agent has for one answer. */
  agentTimeoutMs: number
}

export interface StepResult {
  readonly step: string
  readonly outcome: 'passed' | 'failed' | 'done by hand'
  readonly detail?: string
}

const READ_PROMPT =
  'List my connectors. Then call one read-only tool on each connector and tell me one fact from each result. Do not change any data.'

const buildPrompt = (connector: string) =>
  `Build an artifact for my connector "${connector}". It needs a list of existing items, and a form that creates one new item with the tool that fits best. ` +
  'Give the main text field the visible label "Title" and the submit button the text "Create". ' +
  'The form must work when only "Title" is filled: the artifact loads a default for every other field that the tool requires (for example the first team). ' +
  'After a successful create, show the result in an element with role="status". Show errors in an element with role="alert". ' +
  'Do not create anything yourself: only the artifact writes.'

/**
 * Waits until the mouse reaches an element inside an artifact frame. The frame
 * runs in its own process, and for a moment after it appears Chromium still
 * routes the pointer to the app page, so a click in that moment goes nowhere.
 */
export async function pointerReaches(target: Locator): Promise<void> {
  await expect(async () => {
    await target.hover()
    expect(await target.evaluate((element) => element.matches(':hover'))).toBe(true)
  }).toPass({ timeout: 15_000 })
}

/** The left column of the window. */
export const sidebarOf = (window: Page) => window.getByRole('complementary', { name: 'Sidebar' })

/** Shows a page in the middle column, with the item of the left column. */
export async function openPage(window: Page, name: 'Artifacts' | 'Connectors' | 'Settings'): Promise<void> {
  await sidebarOf(window).getByRole('button', { name, exact: true }).click()
  await expect(window.getByRole('main').getByRole('heading', { level: 2, name, exact: true })).toBeVisible()
}

/** Shows the session in the middle column: its row, or a new session while the list has no row. */
export async function openSession(window: Page): Promise<void> {
  const row = sidebarOf(window).getByRole('list', { name: 'Sessions' }).getByRole('button')
  await ((await row.count()) > 0 ? row.first() : sidebarOf(window).getByRole('button', { name: 'New session', exact: true })).click()
  await expect(window.getByRole('textbox', { name: 'Message to the agent' })).toBeVisible()
}

export async function runAcceptance(options: AcceptanceOptions): Promise<StepResult[]> {
  const { say, confirm, handOver, outDir } = options
  const results: StepResult[] = []
  await mkdir(outDir, { recursive: true })
  let shots = 0
  const shot = async (window: Page, name: string) => {
    await window.waitForTimeout(300)
    shots += 1
    const file = join(outDir, `${String(shots).padStart(2, '0')}-${name}.png`)
    await window.screenshot({ path: file, animations: 'disabled' })
    say(`  screenshot: ${file}`)
  }
  const step = async (name: string, run: () => Promise<StepResult['outcome'] | void>): Promise<boolean> => {
    say(`\n${name}`)
    try {
      const outcome = (await run()) ?? 'passed'
      results.push({ step: name, outcome })
      say(`  ${outcome}`)
      return true
    } catch (error) {
      const detail = error instanceof Error ? error.message.split('\n')[0] : String(error)
      results.push({ step: name, outcome: 'failed', detail })
      say(`  failed: ${detail}`)
      return false
    }
  }

  let app = await options.launch()
  let window = await app.firstWindow({ timeout: 120_000 })
  const conversation = () => window.getByRole('log', { name: 'Messages' })
  const panel = () => window.getByRole('complementary', { name: 'Artifact' })
  const frame = (): FrameLocator => panel().frameLocator('iframe')
  const connectorNames: string[] = []

  /** Sends one message and waits for the end of the turn. A write that the agent asks for goes to the person. */
  const ask = async (text: string) => {
    const turnsBefore = await userTurns(window)
    if (!(await window.getByRole('textbox', { name: 'Message to the agent' }).isVisible())) await openSession(window)
    await window.getByRole('textbox', { name: 'Message to the agent' }).fill(text)
    await window.getByRole('button', { name: 'Send' }).click()
    await expect.poll(() => userTurns(window)).toBe(turnsBefore + 1)
    const approval = conversation().getByRole('button', { name: 'Allow once' }).first()
    const deadline = Date.now() + options.agentTimeoutMs
    while (Date.now() < deadline) {
      const status = (await screenSession(window))?.status
      if (status === 'failed') throw new Error(`the agent stopped: ${await conversation().getByRole('alert').last().innerText()}`)
      if (status === 'idle') return
      if (await approval.isVisible()) {
        const card = approval.locator('xpath=ancestor::section[1]')
        const allowed = await confirm(`The agent asks to run a tool that can change data:\n${await card.innerText()}\nAllow it once?`)
        await card.getByRole('button', { name: allowed ? 'Allow once' : 'Deny' }).click()
      }
      await window.waitForTimeout(500)
    }
    throw new Error(`the agent did not finish within ${options.agentTimeoutMs / 1000} s`)
  }

  try {
    // Before anything is stored: real tokens must not go under the fixed key of the test driver.
    const fixedKey = await app.evaluate(({ app: electronApp }) => electronApp.commandLine.hasSwitch('use-mock-keychain'))
    if (options.keychain === 'system' && fixedKey) {
      results.push({ step: '0. Tokens go to the keychain of the system', outcome: 'failed', detail: 'the app still has the fixed key of the test driver' })
      say('\nStopped before any server was added: the app would store real tokens under the fixed key of the test driver.')
      return results
    }

    const ready = await step('1. The app starts and Claude Code is ready', async () => {
      await expect(window.getByRole('heading', { name: 'What do you want to build?' })).toBeVisible({ timeout: 30_000 })
      await shot(window, 'ready')
    })
    if (!ready) {
      say('  Open the app with `pnpm dev` and follow the setup guide, then run this script again.')
      return results
    }

    const connected = await step('2. Two MCP servers are added by URL and authorized', async () => {
      await openPage(window, 'Connectors')
      const list = window.getByRole('list', { name: 'Connectors' })
      for (const url of options.serverUrls) {
        const before = await list.getByRole('listitem').count().catch(() => 0)
        await window.getByRole('button', { name: 'Add connector' }).click()
        await window.getByRole('textbox', { name: 'MCP server URL' }).fill(url)
        await window.getByRole('button', { name: 'Connect', exact: true }).click()
        say(`  ${url}: finish the authorization in your browser if it opens.`)
        const form = window.getByRole('form', { name: 'Add a connector' })
        await expect(async () => {
          if (await form.getByRole('alert').isVisible()) throw new Error(await form.getByRole('alert').innerText())
          expect(await list.getByRole('listitem').count()).toBe(before + 1)
        }).toPass({ timeout: options.authorizeTimeoutMs })
        const item = list.getByRole('listitem').nth(before)
        await expect(item).toContainText('Connected')
        connectorNames.push((await item.innerText()).split('\n')[0]!.trim())
      }
      await shot(window, 'connectors')
    })
    if (!connected) return results

    await step('3. The agent calls a tool on each server', async () => {
      await ask(READ_PROMPT)
      for (const name of connectorNames) {
        await expect(conversation().getByRole('group', { name: new RegExp(`on ${escapeRegExp(name)}: Succeeded$`) }).first()).toBeVisible()
      }
      await shot(window, 'agent-read')
    })

    let artifactId: string | undefined
    const built = await step('4. The agent builds an artifact, and you approve its tools once', async () => {
      await ask(buildPrompt(connectorNames[0]!))
      await expect(panel()).toBeVisible()
      const approve = panel().getByRole('button', { name: 'Allow', exact: true })
      // The panel shows the approval or the artifact. Wait for one of them before the script decides.
      await expect(approve.or(panel().locator('iframe'))).toBeVisible({ timeout: 60_000 })
      if (await approve.isVisible()) {
        await shot(window, 'artifact-approval')
        const tools = await panel().getByRole('list', { name: 'Tools to approve' }).innerText()
        if (!(await confirm(`The artifact asks for these tools:\n${tools}\nAllow them?`))) throw new Error('you did not allow the tools')
        await approve.click()
      }
      await expect(panel().locator('iframe')).toBeVisible()
      artifactId = await window.evaluate(async () => (await self.ultra.artifacts.list()).find((entry) => entry.ok)?.id)
      await shot(window, 'artifact-open')
    })
    if (!built || !artifactId) return results

    await step('5. A value typed into the artifact reaches the MCP server, and the artifact shows the result', async () => {
      const title = frame().getByLabel('Title', { exact: true })
      const create = frame().getByRole('button', { name: 'Create', exact: true })
      // The artifact loads its data first. Give the form time to appear before the script gives up on it.
      const found = await expect(async () => expect([await title.count(), await create.count()]).toEqual([1, 1]))
        .toPass({ timeout: 20_000 })
        .then(() => true, () => false)
      if (!found) {
        await handOver(
          `The artifact does not have the field "Title" and the button "Create" that the script expects. Create one item named "${options.writeValue}" in the artifact yourself.`
        )
        await shot(window, 'artifact-write-by-hand')
        return 'done by hand'
      }
      await title.fill(options.writeValue)
      await shot(window, 'artifact-form-filled')
      if (!(await confirm(`The next click creates a real item named "${options.writeValue}" on ${connectorNames[0]}. Continue?`))) {
        throw new Error('you stopped the write')
      }
      const statusBefore = await frame().getByRole('status').allInnerTexts()
      await pointerReaches(create)
      await create.click()
      // A result is new text: a status that was not there before the click, or the value in the page.
      const shown = await expect(async () => {
        const statusNow = (await frame().getByRole('status').allInnerTexts()).filter((text) => /\S/.test(text) && !statusBefore.includes(text))
        const valueInPage = await frame().getByText(options.writeValue).count()
        expect(statusNow.length + valueInPage).toBeGreaterThan(0)
      })
        .toPass({ timeout: 60_000 })
        .then(() => true, () => false)
      await shot(window, 'artifact-write-result')
      if (!shown) {
        await handOver('The artifact showed no new result within 60 s. Look at the artifact, and finish or repeat the create by hand if you want to.')
        await shot(window, 'artifact-write-by-hand')
        return 'done by hand'
      }
    })

    await step('6. The app refuses a tool that the artifact did not declare', async () => {
      const answer = await window.evaluate(
        ([id, connector]) => self.ultra.artifacts.callTool(id!, connector!, 'tool_that_no_artifact_declared', {}),
        [artifactId, 'any-connector']
      )
      expect(answer).toMatchObject({ ok: false, message: expect.stringContaining('did not declare') })
    })

    await step('7. After a restart the artifact is in the list and opens without a new approval', async () => {
      const title = (await panel().getByRole('heading').first().innerText()).trim()
      await panel().getByRole('button', { name: 'Close artifact' }).click()
      await app.close()
      app = await options.launch()
      window = await app.firstWindow({ timeout: 120_000 })
      await openPage(window, 'Artifacts')
      await window.getByRole('list', { name: 'Artifacts' }).getByRole('button', { name: title, exact: true }).click()
      await expect(panel().locator('iframe')).toBeVisible()
      await expect(panel().getByRole('button', { name: 'Allow', exact: true })).toHaveCount(0)
      await shot(window, 'artifact-after-restart')
    })
    return results
  } finally {
    await app.close().catch(() => undefined)
  }
}

/** The status and the user messages of the session with the newest activity, which is the one on the screen. */
async function screenSession(window: Page): Promise<{ status: string; userTurns: number } | undefined> {
  return window.evaluate(async () => {
    const [newest] = [...(await self.ultra.sessions.list())].sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt))
    const opened = newest && (await self.ultra.sessions.open(newest.id))
    if (!opened?.ok) return undefined
    return { status: opened.view.chat.status, userTurns: opened.view.chat.items.filter((item) => item.kind === 'user').length }
  })
}

async function userTurns(window: Page): Promise<number> {
  return (await screenSession(window))?.userTurns ?? 0
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function printSummary(results: readonly StepResult[], say: (line: string) => void): boolean {
  say('\nSummary')
  for (const result of results) {
    say(`  ${result.outcome.padEnd(12)} ${result.step}${result.detail ? ` (${result.detail})` : ''}`)
  }
  const complete = results.length === 7 && results.every((result) => result.outcome !== 'failed')
  const byHand = results.filter((result) => result.outcome === 'done by hand').length
  if (!complete) say('\nNot every step passed.')
  else if (byHand > 0) say(`\nNo step failed. The script did not check ${byHand} of them: you did that part by hand. Look at the screenshot of each.`)
  else say('\nEvery step passed.')
  say('The script cannot see the server. Open the server and check that the new item is there.')
  return complete
}
