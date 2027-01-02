import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { buildArtifact, frameOf, panelOf } from './artifact-helpers'
import { addConnector, approveAuthorizationInBrowser, expect, leaveAuthorizationPending, noteTools, openPage, openSession, readyClaude, send, sidebarOf, test, type FakeAgent } from './fixtures'

test.use({ claude: readyClaude })

const PAGES = ['Artifacts', 'Connectors', 'Settings'] as const

const width = (locator: Locator) => locator.evaluate((element) => element.getBoundingClientRect().width)
const box = (locator: Locator) =>
  locator.evaluate((element) => {
    const { left, right } = element.getBoundingClientRect()
    return { left, right, fits: element.scrollWidth <= element.clientWidth }
  })

/** Presses the mouse on the border, moves it to each x in turn, and releases it. Returns what `measure` saw after each move. */
async function drag<T>(window: Page, border: Locator, xs: number[], measure: () => Promise<T>): Promise<T[]> {
  const handle = (await border.boundingBox())!
  const y = handle.y + handle.height / 2
  let at = handle.x + handle.width / 2
  await window.mouse.move(at, y)
  await window.mouse.down()
  const seen: T[] = []
  for (const x of xs) {
    // One step of at most 20 px in each animation frame, as a hand moves a mouse.
    const steps = Math.max(1, Math.ceil(Math.abs(x - at) / 20))
    for (let step = 1; step <= steps; step++) {
      await window.mouse.move(at + ((x - at) * step) / steps, y)
      await nextFrames(window)
    }
    at = x
    seen.push(await measure())
  }
  await window.mouse.up()
  await nextFrames(window)
  return seen
}

// The library applies a pointer move in the next animation frame.
const nextFrames = (window: Page) => window.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))

const borderX = async (border: Locator) => {
  const handle = (await border.boundingBox())!
  return handle.x + handle.width / 2
}

async function setWindowWidth(app: ElectronApplication, window: Page, contentWidth: number): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow, session }, width) => {
      const shown = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.session === session.defaultSession)!
      shown.setContentSize(width, shown.getContentSize()[1]!)
    },
    contentWidth
  )
  await expect.poll(() => window.evaluate(() => document.documentElement.clientWidth)).toBe(contentWidth)
}

/** Reads the columns until two reads in a row, one frame apart, agree: the layout follows a window resize a few frames later. */
async function settledColumns(window: Page) {
  const read = () => Promise.all([sidebarOf(window), window.getByRole('main'), panelOf(window)].map(box))
  let last = await read()
  for (;;) {
    await nextFrames(window)
    const next = await read()
    if (JSON.stringify(next) === JSON.stringify(last)) return next
    last = next
  }
}

// A new window is never larger than the screen, and the screen of a test
// machine can be narrower than the 1280 px that the app asks for. A window can
// grow wider than the screen later, so each test sets the width of the app.
// The window also moves off the screen: a move of the real mouse over it
// reaches the page and breaks a drag that the test sends at the same time.
const APP_WIDTH = 1280
async function prepareWindow(app: ElectronApplication, window: Page): Promise<void> {
  await setWindowWidth(app, window, APP_WIDTH)
  await app.evaluate(({ BrowserWindow, session }, width) => {
    const shown = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.session === session.defaultSession)!
    shown.setPosition(-width - 100, 200)
  }, APP_WIDTH)
}
test.beforeEach(async ({ electronApp, window }) => {
  await prepareWindow(electronApp, window)
})

const openRightColumn = async (window: Page, agent: FakeAgent) => {
  await buildArtifact(window, agent, { title: 'Board', html: '<h1>Board</h1>', tools: [] })
  await expect(frameOf(window).getByRole('heading', { name: 'Board' })).toBeVisible()
}

// Every visible text and every label that assistive technology reads.
const uiText = (window: Page) =>
  window.evaluate(() =>
    [
      document.body.innerText,
      ...[...document.querySelectorAll('[aria-label], [title], [placeholder]')].flatMap((element) =>
        ['aria-label', 'title', 'placeholder'].map((name) => element.getAttribute(name) ?? '')
      )
    ].join('\n')
  )
const OTHER_WORDS = /\bchats?\b|conversations?/i

test.describe('Three columns', () => {
  test('Start with a ready provider', async ({ window }) => {
    const sidebar = sidebarOf(window)
    const items = ['New session', 'Artifacts', 'Connectors', 'Settings'].map((name) => sidebar.getByRole('button', { name, exact: true }))
    for (const item of items) await expect(item).toBeVisible()
    const sessions = sidebar.getByRole('region', { name: 'Sessions' })
    await expect(sessions).toBeVisible()
    const tops = await Promise.all([...items, sessions].map(async (locator) => (await locator.boundingBox())!.y))
    expect(tops[0]).toBeLessThan(tops[1]!)
    expect(tops[1]).toBeLessThan(tops[2]!)
    expect(tops[2]).toBeLessThan(tops[4]!)
    expect(tops[4]).toBeLessThan(tops[3]!)
    const column = (await sidebar.boundingBox())!
    const settings = (await items[3]!.boundingBox())!
    expect(column.y + column.height - (settings.y + settings.height)).toBeLessThanOrEqual(12)

    const main = window.getByRole('main')
    await expect(main.getByRole('heading', { level: 1 })).toHaveText('New session')
    await expect(main.getByRole('heading', { name: 'What do you want to build?' })).toBeVisible()
    await expect(main.getByRole('textbox', { name: 'Message to the agent' })).toBeVisible()
    await expect(sidebar.getByRole('list', { name: 'Sessions' })).toHaveCount(0)
  })

  test('the middle column reaches the right edge of the window while the right column is closed', async ({ window }) => {
    await expect(window.getByRole('heading', { name: 'What do you want to build?' })).toBeVisible()
    await expect(panelOf(window)).toHaveCount(0)
    const main = await box(window.getByRole('main'))
    expect(main.right).toBe(await window.evaluate(() => document.documentElement.clientWidth))
  })
})

test.describe('Views of the middle column', () => {
  test('Open a page', async ({ window }) => {
    const sidebar = sidebarOf(window)
    const main = window.getByRole('main')
    for (const name of PAGES) {
      await sidebar.getByRole('button', { name, exact: true }).click()
      await expect(main.getByRole('heading', { level: 2, name, exact: true })).toBeVisible()
      await expect(main.getByRole('heading', { level: 1 })).toHaveText(name)
      await expect(main.getByRole('textbox', { name: 'Message to the agent' })).toHaveCount(0)
      await expect(sidebar.getByRole('button', { name, exact: true })).toHaveAttribute('aria-current', 'page')
      await expect(sidebar.locator('[aria-current]')).toHaveCount(1)
    }
  })

  test('Return to a session', async ({ window, agent }) => {
    const sidebar = sidebarOf(window)
    const messages = window.getByRole('main').getByRole('log', { name: 'Messages' })
    await agent.script([{ type: 'say', text: 'Hello back.' }, { type: 'end' }])
    await send(window, 'Hello')
    await expect(messages.getByText('Hello back.')).toBeVisible()

    await openPage(window, 'Settings')
    await expect(messages).toHaveCount(0)
    const row = sidebar.getByRole('list', { name: 'Sessions' }).getByRole('button', { name: 'Hello', exact: true })
    await row.click()
    await expect(messages.getByText('Hello back.')).toBeVisible()
    for (const name of PAGES) await expect(sidebar.getByRole('button', { name, exact: true })).not.toHaveAttribute('aria-current')
    await expect(row).toHaveAttribute('aria-current', 'page')
  })

  test('a draft in the message box is still there after a page', async ({ window, agent }) => {
    await agent.script([{ type: 'say', text: 'Hello back.' }, { type: 'end' }])
    await send(window, 'Hello')
    await expect(window.getByRole('log', { name: 'Messages' }).getByText('Hello back.')).toBeVisible()
    const box = window.getByRole('textbox', { name: 'Message to the agent' })
    await box.fill('A draft')

    await openPage(window, 'Settings')
    await sidebarOf(window).getByRole('list', { name: 'Sessions' }).getByRole('button', { name: 'Hello', exact: true }).click()
    await expect(box).toHaveValue('A draft')
  })

  test('text in an artifact form is still there after a page, and the page hides the right column', async ({ window, agent }) => {
    await buildArtifact(window, agent, { title: 'Form', html: '<label>Title <input name="title"></label>', tools: [] })
    const field = frameOf(window).getByRole('textbox', { name: 'Title' })
    await field.fill('Half typed')

    await openPage(window, 'Artifacts')
    await expect(panelOf(window)).toHaveCount(0)
    await expect(window.getByRole('separator', { name: 'Resize panel' })).toHaveCount(0)
    expect((await box(window.getByRole('main'))).right).toBe(await window.evaluate(() => document.documentElement.clientWidth))

    await sidebarOf(window).getByRole('list', { name: 'Sessions' }).getByRole('button', { name: 'Build Form', exact: true }).click()
    await expect(field).toHaveValue('Half typed')
  })

  test('an authorization in progress on the Connectors page is still there after a session', async ({ electronApp, window, startMcpServer }) => {
    const notes = await startMcpServer({ name: 'notes', title: 'Notes', tools: noteTools() })
    await leaveAuthorizationPending(electronApp)
    await addConnector(window, notes.mcpUrl)
    const form = window.getByRole('form', { name: 'Add a connector' })
    await expect(form.getByRole('status')).toHaveText('Finish the authorization in your browser.')

    await openSession(window)
    await openPage(window, 'Connectors')
    await expect(form.getByRole('button', { name: 'Cancel' })).toBeVisible()
    await form.getByRole('button', { name: 'Cancel' }).click()
    await expect(form.getByRole('alert')).toHaveText('The authorization was cancelled.')
  })
})

test.describe('Collapse of the left column', () => {
  test('Hide and show', async ({ window }) => {
    const sidebar = sidebarOf(window)
    const main = window.getByRole('main')
    const shown = await width(sidebar)

    await sidebar.getByRole('button', { name: 'Hide sidebar' }).click()
    await expect(sidebar).toHaveCount(0)
    expect((await box(main)).left).toBe(0)
    const show = main.locator('header').getByRole('button', { name: 'Show sidebar' })
    await expect(show).toBeVisible()

    await show.click()
    await expect(sidebar).toBeVisible()
    expect(await width(sidebar)).toBe(shown)
    await expect(show).toHaveCount(0)
  })

  test('after a key press, focus moves to the button that undoes it', async ({ window }) => {
    // The focused element of the page. `toBeFocused` also asks for the focus of
    // the window, and the window of a test stays in the background.
    const focused = () => window.evaluate(() => document.activeElement?.getAttribute('aria-label'))
    // The message box takes the focus when the app is ready. That must happen before the key press.
    await expect.poll(focused).toBe('Message to the agent')
    await window.getByRole('button', { name: 'Hide sidebar' }).press('Enter')
    await expect.poll(focused).toBe('Show sidebar')
    await window.getByRole('button', { name: 'Show sidebar' }).press('Enter')
    await expect.poll(focused).toBe('Hide sidebar')
  })
})

test.describe('Column width by drag', () => {
  test('Limits of the left column', async ({ window }) => {
    const sidebar = sidebarOf(window)
    const border = window.getByRole('separator', { name: 'Resize sidebar' })
    const start = await borderX(border)

    const [toRight] = await drag(window, border, [start + 600], () => width(sidebar))
    expect(toRight).toBeCloseTo(400, 0)
    expect(await width(sidebar)).toBeCloseTo(400, 0)

    const [toEdge] = await drag(window, border, [0], () => width(sidebar))
    expect(toEdge).toBeCloseTo(200, 0)
    expect(await width(sidebar)).toBeCloseTo(200, 0)
  })

  test('The middle column keeps its minimum', async ({ window, agent }) => {
    await openRightColumn(window, agent)
    const sidebar = sidebarOf(window)
    const main = window.getByRole('main')
    const border = window.getByRole('separator', { name: 'Resize panel' })
    const left = await width(sidebar)
    const measure = async () => ({ left: await width(sidebar), middle: await width(main), right: await width(panelOf(window)) })

    // The first move puts the border where the middle column is 340 px wide. The second one goes on to the left edge of the window.
    const [atMinimum, atEdge] = await drag(window, border, [left + 1 + 340, 0], measure)
    expect(atMinimum!.middle).toBeCloseTo(340, 0)
    expect(atEdge).toEqual(atMinimum)
    expect(atEdge!.left).toBe(left)
    expect(await measure()).toEqual(atEdge)
  })
})

test.describe('Columns fit a small window', () => {
  test('Smallest window', async ({ electronApp, window, agent }) => {
    const sidebar = sidebarOf(window)
    await openRightColumn(window, agent)
    // The drag ends over the artifact frame.
    const border = window.getByRole('separator', { name: 'Resize sidebar' })
    const [left400] = await drag(window, border, [(await borderX(border)) + 600], () => width(sidebar))
    expect(left400).toBeCloseTo(400, 0)

    await setWindowWidth(electronApp, window, 940)
    const [left, middle, right] = await settledColumns(window)
    expect(right!.right - right!.left).toBeCloseTo(320, 0)
    expect(middle!.right - middle!.left).toBeGreaterThanOrEqual(339.5)
    expect(left!.left).toBe(0)
    expect(left!.right).toBeLessThanOrEqual(middle!.left)
    expect(middle!.right).toBeLessThanOrEqual(right!.left)
    expect(right!.right).toBeCloseTo(940, 0)
    for (const column of [left, middle, right]) expect(column!.fits).toBe(true)
    expect(await window.evaluate(() => document.documentElement.scrollWidth)).toBe(940)
  })
})

test.describe('Layout state between starts', () => {
  test('Restart', async ({ window, agent, launcher, electronApp }) => {
    await expect(window.getByRole('heading', { name: 'What do you want to build?' })).toBeVisible()
    const leftBorder = window.getByRole('separator', { name: 'Resize sidebar' })
    const [left] = await drag(window, leftBorder, [(await borderX(leftBorder)) + 300 - (await width(sidebarOf(window)))], () => width(sidebarOf(window)))
    expect(left).toBeCloseTo(300, 0)
    await openRightColumn(window, agent)
    const rightBorder = window.getByRole('separator', { name: 'Resize panel' })
    // The pointer moves over the artifact frame.
    const [right] = await drag(window, rightBorder, [(await borderX(rightBorder)) + (await width(panelOf(window))) - 400], () => width(panelOf(window)))
    expect(right).toBeCloseTo(400, 0)
    // A key press on the border also sets a width.
    await rightBorder.press('ArrowLeft')
    await nextFrames(window)
    const stepped = await width(panelOf(window))
    expect(stepped).toBeGreaterThan(right! + 20)
    await sidebarOf(window).getByRole('button', { name: 'Hide sidebar' }).click()
    await expect(sidebarOf(window)).toHaveCount(0)
    await electronApp.close()

    const restartedApp = await launcher.launch()
    const restarted = await restartedApp.firstWindow()
    await prepareWindow(restartedApp, restarted)
    const show = restarted.getByRole('main').getByRole('button', { name: 'Show sidebar' })
    await expect(show).toBeVisible()
    await expect(sidebarOf(restarted)).toHaveCount(0)
    await show.click()
    await expect(sidebarOf(restarted)).toBeVisible()
    expect(await width(sidebarOf(restarted))).toBeCloseTo(300, 0)

    await openPage(restarted, 'Artifacts')
    await restarted.getByRole('list', { name: 'Artifacts' }).getByRole('button', { name: 'Board', exact: true }).click()
    await expect(panelOf(restarted)).toBeVisible()
    expect(Math.abs((await width(panelOf(restarted))) - stepped)).toBeLessThanOrEqual(1)
  })
})

test.describe('One word for a conversation', () => {
  test('Button texts', async ({ electronApp, window, agent, startMcpServer }) => {
    await expect(sidebarOf(window).getByRole('button', { name: 'New session', exact: true })).toBeVisible()
    expect(await uiText(window)).not.toMatch(OTHER_WORDS)

    const notes = await startMcpServer({ name: 'notes', title: 'Notes', tools: noteTools() })
    await approveAuthorizationInBrowser(electronApp)
    await addConnector(window, notes.mcpUrl)
    await expect(window.getByRole('list', { name: 'Connectors' })).toContainText('Connected')
    await agent.script([{ type: 'callTool', server: 'notes', tool: 'create_note', arguments: { title: 'One' } }, { type: 'exit', code: 3 }, { type: 'end' }])
    await send(window, 'Create a note')

    const approval = window.getByRole('region', { name: 'Approve create_note on Notes' })
    await expect(approval.getByRole('button')).toHaveText(['Allow once', 'Allow for this session', 'Deny'])
    expect(await uiText(window)).not.toMatch(OTHER_WORDS)

    await approval.getByRole('button', { name: 'Deny' }).click()
    const error = window.getByRole('log', { name: 'Messages' }).getByRole('alert')
    await expect(error).toContainText('The agent stopped before it finished (exit code 3).')
    await expect(error.getByRole('button')).toHaveText(['Restart session'])
    expect(await uiText(window)).not.toMatch(OTHER_WORDS)
  })
})
