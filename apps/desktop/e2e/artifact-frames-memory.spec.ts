import type { ElectronApplication, Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { panelOf } from './artifact-helpers'
import { expect, openPage, openSession, readyClaude, send, test } from './fixtures'

// Prototype P5 of the change rework-app-shell: the memory of 1, 5 and 10 artifact frames that stay mounted in the
// app window, as the tabs of a session would keep them. Run it with
// MEASURE_ARTIFACT_FRAMES=1 pnpm --filter ultra-desktop test:e2e e2e/artifact-frames-memory.spec.ts
test.skip(!process.env.MEASURE_ARTIFACT_FRAMES, 'set MEASURE_ARTIFACT_FRAMES=1 to measure the memory of artifact frames')
test.use({ claude: readyClaude })

const COUNTS = [0, 1, 5, 10] as const
const RUNS = 5
const SETTLE_MS = 3000
const ROWS = 100

const HTML = `
<h1>Orders</h1>
<form id="add">
  <label>Item <input name="item" required></label>
  <label>Amount <input name="amount" type="number" value="1"></label>
  <div class="row"><button>Add</button></div>
</form>
<input id="filter" type="search" aria-label="Filter orders">
<table aria-label="Orders"><thead><tr><th>Item</th><th>Amount</th><th>Done</th></tr></thead><tbody id="rows"></tbody></table>
<script>
  const rows = Array.from({ length: ${ROWS} }, (_, i) => ({ item: 'Item ' + (i + 1), amount: (i % 7) + 1, done: i % 3 === 0 }))
  function render() {
    const filter = document.getElementById('filter').value.toLowerCase()
    document.getElementById('rows').replaceChildren(...rows.filter((row) => row.item.toLowerCase().includes(filter)).map((row) => {
      const tr = document.createElement('tr')
      const box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: row.done })
      box.addEventListener('change', () => { row.done = box.checked })
      tr.append(Object.assign(document.createElement('td'), { textContent: row.item }), Object.assign(document.createElement('td'), { textContent: row.amount }), document.createElement('td'))
      tr.lastChild.append(box)
      return tr
    }))
  }
  document.getElementById('filter').addEventListener('input', render)
  document.getElementById('add').addEventListener('submit', (event) => {
    event.preventDefault()
    const values = new FormData(event.target)
    rows.unshift({ item: String(values.get('item')), amount: Number(values.get('amount')), done: false })
    render()
  })
  render()
</script>`

/** RSS is `workingSetSize` of `app.getAppMetrics()`. Footprint is `phys_footprint` of macOS, the "Memory" of Activity Monitor. */
interface Memory {
  readonly rssMb: number
  readonly footprintMb: number
}

interface Sample {
  readonly frames: number
  readonly frameProcesses: number
  readonly window: Memory
  readonly renderers: Memory
  readonly app: Memory
}

/** Adds frames the way ArtifactFrame renders them: the view of the main process gives src and sandbox. The newest frame shows, the others are hidden like inactive tabs. */
async function mountFrames(page: Page, ids: readonly string[]): Promise<void> {
  await page.evaluate(async (ids) => {
    const host =
      document.getElementById('p5-frames') ??
      document.body.appendChild(Object.assign(document.createElement('div'), { id: 'p5-frames', style: 'position:fixed;top:0;right:0;width:480px;height:100%' }))
    for (const id of ids) {
      const opened = await self.ultra.artifacts.open(id)
      if (!opened.ok) throw new Error(opened.message)
      for (const frame of Array.from(host.children)) (frame as HTMLElement).hidden = true
      const frame = Object.assign(document.createElement('iframe'), { title: opened.artifact.title, src: opened.artifact.src, referrerPolicy: 'no-referrer' })
      frame.setAttribute('sandbox', opened.artifact.sandbox)
      frame.dataset.p5 = id
      frame.style.cssText = 'width:100%;height:100%;border:0'
      host.appendChild(frame)
    }
  }, ids)
  for (const id of ids) {
    await expect(page.frameLocator(`iframe[data-p5="${id}"]`).locator('#rows tr')).toHaveCount(ROWS)
  }
}

function footprintMb(pids: readonly number[], file: string): number {
  execFileSync('footprint', ['-j', file, '--noCategories', '-f', 'bytes', ...pids.flatMap((pid) => ['-p', String(pid)])], { stdio: 'ignore' })
  return (JSON.parse(readFileSync(file, 'utf8')) as { 'total footprint': number })['total footprint'] / 2 ** 20
}

async function measure(app: ElectronApplication, windowUrl: string, footprintFile: string): Promise<Sample> {
  const { frames, frameProcesses, windowPid, processes } = await app.evaluate(({ app, webContents }, windowUrl) => {
    const contents = webContents.getAllWebContents().find((candidate) => candidate.getURL() === windowUrl)
    if (!contents) throw new Error('no app window')
    const windowPid = contents.getOSProcessId()
    const frames = contents.mainFrame.framesInSubtree.filter((frame) => frame.url.startsWith('artifact://'))
    return {
      frames: frames.length,
      frameProcesses: new Set(frames.map((frame) => frame.osProcessId).filter((pid) => pid !== windowPid)).size,
      windowPid,
      processes: app.getAppMetrics().map((metric) => ({ pid: metric.pid, renderer: metric.type === 'Tab', kb: metric.memory.workingSetSize }))
    }
  }, windowUrl)
  const memory = (list: typeof processes): Memory => ({
    rssMb: list.reduce((sum, process) => sum + process.kb, 0) / 1024,
    footprintMb: footprintMb(
      list.map((process) => process.pid),
      footprintFile
    )
  })
  return {
    frames,
    frameProcesses,
    window: memory(processes.filter((process) => process.pid === windowPid)),
    renderers: memory(processes.filter((process) => process.renderer)),
    app: memory(processes)
  }
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!
const mb = (value: number) => `${value.toFixed(1)} MB`

test('prints the memory of 1, 5 and 10 artifact frames', async ({ electronApp, window, agent, launcher }) => {
  test.setTimeout(RUNS * 120_000)
  const count = COUNTS.at(-1)!
  await agent.script([
    ...Array.from({ length: count }, (_, i) => ({
      type: 'callTool' as const,
      server: 'ultra',
      tool: 'artifact_create',
      arguments: { title: `Orders ${i + 1}`, html: HTML, tools: [] }
    })),
    { type: 'say', text: 'Built them.' },
    { type: 'end' }
  ])
  await send(window, 'Build the order tools')
  await expect(window.getByRole('log', { name: 'Messages' }).getByText('Built them.')).toBeVisible()
  const ids = await window.evaluate(async () => (await self.ultra.artifacts.list()).map((entry) => entry.id))
  expect(ids).toHaveLength(count)
  // The app opens the last artifact that the agent made, and opens it again after a restart.
  await panelOf(window).getByRole('button', { name: 'Close artifact' }).click()
  await expect(panelOf(window)).toHaveCount(0)
  await electronApp.close()

  const samples = new Map<number, Sample[]>(COUNTS.map((frames) => [frames, []]))
  for (let run = 1; run <= RUNS; run++) {
    const app = await launcher.launch()
    const page = await app.firstWindow()
    await openPage(page, 'Artifacts')
    await expect(page.getByRole('list', { name: 'Artifacts' }).getByRole('listitem')).toHaveCount(count)
    await openSession(page)
    await expect(panelOf(page)).toHaveCount(0)
    let mounted = 0
    for (const frames of COUNTS) {
      await mountFrames(page, ids.slice(mounted, frames))
      mounted = frames
      await page.waitForTimeout(SETTLE_MS)
      const sample = await measure(app, page.url(), test.info().outputPath('footprint.json'))
      expect(sample.frames).toBe(frames)
      expect(sample.frameProcesses).toBe(frames)
      samples.get(frames)!.push(sample)
      const both = (memory: Memory) => `${mb(memory.footprintMb)} footprint, ${mb(memory.rssMb)} RSS`
      console.log(
        `run ${run}, ${frames} frames in ${sample.frameProcesses} own processes: all renderers ${both(sample.renderers)}; window ${both(sample.window)}; app ${both(sample.app)}`
      )
    }
    await app.close()
  }

  const medianOf = (frames: number, value: (sample: Sample) => number) => median(samples.get(frames)!.map(value))
  const base = medianOf(0, (sample) => sample.renderers.footprintMb)
  console.log(`0 frames: all renderers ${mb(base)} footprint, ${mb(medianOf(0, (sample) => sample.renderers.rssMb))} RSS (median of ${RUNS} runs)`)
  for (const frames of COUNTS.slice(1)) {
    const footprints = samples.get(frames)!.map((sample) => sample.renderers.footprintMb)
    console.log(
      `${frames} ${frames === 1 ? 'frame' : 'frames'}: ${mb(median(footprints))} (footprint of all renderer processes, median of ${RUNS} runs, range ${mb(Math.min(...footprints))} to ${mb(Math.max(...footprints))}, ` +
        `${mb(median(footprints) - base)} over 0 frames; all renderers ${mb(medianOf(frames, (sample) => sample.renderers.rssMb))} RSS, ` +
        `window ${mb(medianOf(frames, (sample) => sample.window.footprintMb))} footprint, app ${mb(medianOf(frames, (sample) => sample.app.footprintMb))} footprint)`
    )
  }
})
