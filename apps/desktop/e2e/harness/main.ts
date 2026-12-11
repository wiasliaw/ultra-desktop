import { createMcpGateway } from '@ultra-desktop/mcp-gateway'
import { followAuthorizationRedirect } from '@ultra-desktop/mcp-gateway/testing'
import { app, safeStorage } from 'electron'
import { join } from 'node:path'
import { connectors } from '../../src/main/connectors'
import { createSafeStorageSecretStore } from '../../src/main/safe-storage-secret-store'
import { userDataOverride } from '../../src/main/user-data'

app.setName('Ultra Desktop E2E')
// Playwright's Electron loader adds these switches, which swap the macOS Keychain for a mock key.
app.commandLine.removeSwitch('use-mock-keychain')
app.commandLine.removeSwitch('password-store')
const userDataDir = userDataOverride(process.env)
if (userDataDir) {
  app.setPath('userData', userDataDir)
}

async function gatewayFor(mcpUrl: string) {
  await app.whenReady()
  return createMcpGateway({
    connectors: { linear: { ...connectors.linear, url: mcpUrl } },
    secretStore: createSafeStorageSecretStore(join(app.getPath('userData'), 'secrets'), safeStorage),
    openBrowser: followAuthorizationRedirect,
    log: console
  })
}

export interface GatewayHarness {
  connect(mcpUrl: string): Promise<unknown>
  resume(mcpUrl: string): Promise<unknown>
}

const harness: GatewayHarness = {
  async connect(mcpUrl) {
    const gateway = await gatewayFor(mcpUrl)
    const result = await gateway.connect('linear')
    return {
      result,
      accessToken: await gateway.accessToken('linear'),
      mockKeychain: app.commandLine.hasSwitch('use-mock-keychain')
    }
  },
  async resume(mcpUrl) {
    const gateway = await gatewayFor(mcpUrl)
    return { status: await gateway.status('linear'), accessToken: await gateway.accessToken('linear') }
  }
}

Object.assign(globalThis, { gatewayHarness: harness })
