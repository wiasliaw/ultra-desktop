import { _electron as electron, type ElectronApplication } from '@playwright/test'
import { startFakeOAuthServer } from '@ultra-desktop/mcp-gateway/testing'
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
  const server = await startFakeOAuthServer()
  const output: string[] = []
  const launch = async (): Promise<ElectronApplication> => {
    const electronApp = await electron.launch({
      args: ['out-e2e/main.js'],
      env: { ...process.env, ULTRA_USER_DATA_DIR: userDataDir }
    })
    electronApp.process().stdout?.on('data', (chunk) => output.push(String(chunk)))
    electronApp.process().stderr?.on('data', (chunk) => output.push(String(chunk)))
    return electronApp
  }

  try {
    const first = await launch()
    const connected = await first.evaluate(
      (_electron, mcpUrl) => (globalThis as HarnessGlobal).gatewayHarness.connect(mcpUrl),
      server.mcpUrl
    )
    await first.close()

    const [issued] = server.tokenResponses
    expect(issued).toBeDefined()
    expect(connected).toEqual({ result: { ok: true }, accessToken: issued!.access_token, mockKeychain: false })

    const storeFiles = await filesUnder(join(userDataDir, 'secrets'))
    expect(storeFiles).toHaveLength(1)
    const allFiles = await filesUnder(userDataDir)
    for (const token of [issued!.access_token, issued!.refresh_token]) {
      expect(await filesContaining(storeFiles, token)).toEqual([])
      expect(await filesContaining(allFiles, token)).toEqual([])
    }

    const second = await launch()
    const resumed = await second.evaluate(
      (_electron, mcpUrl) => (globalThis as HarnessGlobal).gatewayHarness.resume(mcpUrl),
      server.mcpUrl
    )
    await second.close()
    expect(resumed).toEqual({ status: 'connected', accessToken: issued!.access_token })

    const logs = output.join('')
    expect(logs).toContain('linear: authorization complete')
    expect([issued!.access_token, issued!.refresh_token].filter((token) => logs.includes(token))).toEqual([])
  } finally {
    await server.close()
  }
})
