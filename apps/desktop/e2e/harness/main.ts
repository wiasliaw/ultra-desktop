import { createMcpGateway, type McpGateway } from '@ultra-desktop/mcp-gateway'
import { followAuthorizationRedirect } from '@ultra-desktop/mcp-gateway/testing'
import { app, safeStorage } from 'electron'
import { join } from 'node:path'
import { createConnectorListStore } from '../../src/main/connector-list-store'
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

async function openGateway(): Promise<McpGateway> {
  await app.whenReady()
  const userData = app.getPath('userData')
  return createMcpGateway({
    secretStore: createSafeStorageSecretStore(join(userData, 'secrets'), safeStorage),
    connectorStore: createConnectorListStore(join(userData, 'connectors.json')),
    openBrowser: followAuthorizationRedirect,
    log: console
  })
}

export interface GatewayHarness {
  add(mcpUrl: string): Promise<unknown>
  resume(id: string, tool: string): Promise<unknown>
}

const harness: GatewayHarness = {
  async add(mcpUrl) {
    const gateway = await openGateway()
    return { result: await gateway.add(mcpUrl), mockKeychain: app.commandLine.hasSwitch('use-mock-keychain') }
  },
  async resume(id, tool) {
    const gateway = await openGateway()
    return { connectors: await gateway.list(), result: await gateway.callTool(id, tool, {}) }
  }
}

Object.assign(globalThis, { gatewayHarness: harness })
