import { _electron as electron, type ElectronApplication } from '@playwright/test'
import { SCRIPTED_LAUNCH_ARGS } from '../acceptance/env'
import { startFakeMcpServer } from '@ultra-desktop/mcp-gateway/testing'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GatewayHarness } from './harness/main'
import { expect, test } from './fixtures'

type HarnessGlobal = typeof globalThis & { gatewayHarness: GatewayHarness }

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name))
}

async function filesContaining(files: string[], needle: string): Promise<string[]> {
  const hits: string[] = []
  for (const file of files) {
    if ((await readFile(file)).includes(needle)) hits.push(file)
  }
  return hits
}

test('stored credentials hold no plaintext token and survive a restart', async ({ userDataDir }) => {
  const server = await startFakeMcpServer({ name: 'Notes', tools: [{ name: 'list_notes', handler: () => ['a note'] }] })
  const output: string[] = []
  const launch = async (): Promise<ElectronApplication> => {
    const electronApp = await electron.launch({
      args: ['out-e2e/main.js', ...SCRIPTED_LAUNCH_ARGS],
      env: { ...process.env, ULTRA_USER_DATA_DIR: userDataDir }
    })
    electronApp.process().stdout?.on('data', (chunk) => output.push(String(chunk)))
    electronApp.process().stderr?.on('data', (chunk) => output.push(String(chunk)))
    return electronApp
  }

  try {
    const connector = { id: 'notes', name: 'Notes', url: server.mcpUrl }
    const first = await launch()
    const added = await first.evaluate(
      (_electron, mcpUrl) => (globalThis as HarnessGlobal).gatewayHarness.add(mcpUrl),
      server.mcpUrl
    )
    await first.close()

    expect(added).toEqual({ result: { ok: true, connector }, mockKeychain: false })
    expect(server.tokenResponses).toHaveLength(1)
    const { access_token, refresh_token } = server.tokenResponses[0]!

    const storeFiles = await filesUnder(join(userDataDir, 'secrets'))
    expect(storeFiles).toHaveLength(1)
    const allFiles = await filesUnder(userDataDir)
    expect(allFiles).toContain(join(userDataDir, 'connectors.json'))
    for (const token of [access_token, refresh_token]) {
      expect(await filesContaining(allFiles, token)).toEqual([])
    }

    const second = await launch()
    const resumed = await second.evaluate(
      (_electron, id) => (globalThis as HarnessGlobal).gatewayHarness.resume(id, 'list_notes'),
      connector.id
    )
    await second.close()
    expect(resumed).toEqual({
      connectors: [{ ...connector, state: 'connected' }],
      result: { ok: true, value: { content: [{ type: 'text', text: '["a note"]' }] } }
    })
    expect(server.calls).toEqual([{ tool: 'list_notes', args: {} }])
    expect(server.tokenResponses).toHaveLength(1)

    const logs = output.join('')
    expect(logs).toContain('notes: connector added')
    expect([access_token, refresh_token].filter((token) => logs.includes(token))).toEqual([])
  } finally {
    await server.close()
  }
})
