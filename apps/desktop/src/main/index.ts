import { createMcpGateway } from '@ultra-desktop/mcp-gateway'
import { app, BrowserWindow, nativeTheme, safeStorage, shell } from 'electron'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { IpcChannel } from '../shared/ultra-api'
import { resolveAgentDefinition } from './agent-definition'
import { AGENT_INSTRUCTIONS } from './agent-instructions'
import { createChatService, HOST_SERVER_NAME } from './chat-service'
import { claudeSearchPath } from './claude-code'
import { createConnectorListStore } from './connector-list-store'
import { broadcast, registerIpc } from './ipc'
import { createSafeStorageSecretStore } from './safe-storage-secret-store'
import { userDataOverride } from './user-data'

const userDataDir = userDataOverride(process.env)
if (userDataDir) {
  app.setPath('userData', userDataDir)
}

const log = {
  info: (message: string) => console.log(message),
  warn: (message: string) => console.warn(message)
}

function createMainWindow(): void {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 940,
    minHeight: 560,
    title: 'Ultra Desktop',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 16 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#17171a' : '#ffffff',
    webPreferences: { preload: fileURLToPath(new URL('../preload/index.cjs', import.meta.url)) }
  })
  const devServerUrl = process.env.ELECTRON_RENDERER_URL
  const appUrl = devServerUrl ?? pathToFileURL(fileURLToPath(new URL('../renderer/index.html', import.meta.url))).href
  void window.loadURL(appUrl)
}

void app.whenReady().then(() => {
  const userData = app.getPath('userData')
  const gateway = createMcpGateway({
    secretStore: createSafeStorageSecretStore(join(userData, 'secrets'), safeStorage),
    connectorStore: createConnectorListStore(join(userData, 'connectors.json')),
    // The agent sees the app's own tools under this name, so no connector can have it.
    reservedIds: [HOST_SERVER_NAME],
    openBrowser: (url) => shell.openExternal(url),
    log
  })
  const agentEnv = { ...process.env, PATH: claudeSearchPath(process.env) }
  const chat = createChatService({
    gateway,
    hostTools: [],
    resolveAgent: (serverNames) => resolveAgentDefinition(agentEnv, AGENT_INSTRUCTIONS, serverNames),
    workspaceDir: join(userData, 'agent-workspace'),
    env: agentEnv,
    log,
    emit: (event) => broadcast(IpcChannel.chatEvent, event)
  })
  registerIpc({ gateway, chat, env: process.env })
  createMainWindow()

  // The agent is a child process tree. It must not outlive the app.
  let agentStopped = false
  app.on('before-quit', (event) => {
    if (agentStopped) return
    event.preventDefault()
    void chat.reset().finally(() => {
      agentStopped = true
      app.quit()
    })
  })
})
