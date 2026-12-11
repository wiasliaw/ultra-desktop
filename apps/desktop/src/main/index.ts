import { AGENT_RUNNER_PACKAGE_NAME } from '@ultra-desktop/agent-runner'
import { GATEWAY_PACKAGE_NAME } from '@ultra-desktop/mcp-gateway'
import { app, BrowserWindow, clipboard, ipcMain } from 'electron'
import { fileURLToPath } from 'node:url'
import { IpcChannel } from '../shared/ultra-api'
import { checkClaudeStatus } from './claude-code'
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
    width: 1024,
    height: 768,
    title: 'Ultra Desktop',
    webPreferences: { preload: fileURLToPath(new URL('../preload/index.cjs', import.meta.url)) }
  })
  const devServerUrl = process.env.ELECTRON_RENDERER_URL
  if (devServerUrl) {
    void window.loadURL(devServerUrl)
  } else {
    void window.loadFile(fileURLToPath(new URL('../renderer/index.html', import.meta.url)))
  }
}

void app.whenReady().then(createMainWindow)
