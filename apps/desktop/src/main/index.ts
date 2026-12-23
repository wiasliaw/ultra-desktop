import { AGENT_RUNNER_PACKAGE_NAME } from '@ultra-desktop/agent-runner'
import { createMcpGateway, GATEWAY_PACKAGE_NAME } from '@ultra-desktop/mcp-gateway'
import { app, BrowserWindow, clipboard, ipcMain, nativeTheme, safeStorage, shell } from 'electron'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { IpcChannel } from '../shared/ultra-api'
import { checkClaudeStatus } from './claude-code'
import { createConnectorListStore } from './connector-list-store'
import { createSafeStorageSecretStore } from './safe-storage-secret-store'
import { userDataOverride } from './user-data'

console.log(`Loaded ${GATEWAY_PACKAGE_NAME} and ${AGENT_RUNNER_PACKAGE_NAME}`)

const userDataDir = userDataOverride(process.env)
if (userDataDir) {
  app.setPath('userData', userDataDir)
}

ipcMain.handle(IpcChannel.checkClaudeStatus, () => checkClaudeStatus(process.env))
ipcMain.handle(IpcChannel.copyText, (_event, text: string) => clipboard.writeText(text))

function createMainWindow(): void {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 560,
    title: 'Ultra Desktop',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 16 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#17171a' : '#ffffff',
    webPreferences: { preload: fileURLToPath(new URL('../preload/index.cjs', import.meta.url)) }
  })
  const devServerUrl = process.env.ELECTRON_RENDERER_URL
  if (devServerUrl) {
    void window.loadURL(devServerUrl)
  } else {
    void window.loadFile(fileURLToPath(new URL('../renderer/index.html', import.meta.url)))
  }
}

void app.whenReady().then(() => {
  createMainWindow()
  createMcpGateway({
    secretStore: createSafeStorageSecretStore(join(app.getPath('userData'), 'secrets'), safeStorage),
    connectorStore: createConnectorListStore(join(app.getPath('userData'), 'connectors.json')),
    reservedIds: ['ultra'],
    openBrowser: (url) => shell.openExternal(url),
    log: console
  })
})
