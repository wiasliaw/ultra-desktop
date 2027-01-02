import { createMcpGateway } from '@ultra-desktop/mcp-gateway'
import { app, BrowserWindow, nativeTheme, protocol, safeStorage, session, shell } from 'electron'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { IpcChannel } from '../shared/ultra-api'
import { resolveAgentDefinition } from './agent-definition'
import { AGENT_INSTRUCTIONS } from './agent-instructions'
import { ARTIFACT_SCHEME } from './artifact-document'
import { serveArtifacts } from './artifact-protocol'
import { createArtifactService } from './artifact-service'
import { claudeSearchPath } from './claude-code'
import { createConnectorListStore } from './connector-list-store'
import { broadcast, registerIpc } from './ipc'
import { keepSystemKeychain } from './keychain'
import { blockNameResolution, lockDownSession, lockDownWebContents } from './network-lockdown'
import { createSafeStorageSecretStore } from './safe-storage-secret-store'
import { SERVER_SCHEME } from './server-document'
import { createServerRuntime } from './server-runtime'
import { createServerService, RESERVED_IDS, type ServerService } from './server-service'
import { createSessionService } from './session-service'
import { createSessionStore } from './session-store'
import { userDataOverride } from './user-data'

const userDataDir = userDataOverride(process.env)
if (userDataDir) {
  app.setPath('userData', userDataDir)
}

// The lock belongs to the user data folder. Two apps on one folder would each write the files of it from their own copy
// in memory, and data that one of them reported as stored would be gone.
const isOnlyApp = app.requestSingleInstanceLock()
if (!isOnlyApp) {
  console.log('Ultra Desktop already runs with this user data folder.')
  app.quit()
}

keepSystemKeychain(app.commandLine, process.env)

// A test run starts the app many times. With ULTRA_STAY_IN_BACKGROUND=1 the app never takes the front from the apps
// of the person who runs it: it has no Dock icon, and it shows its window without making the app active.
const staysInBackground = process.env.ULTRA_STAY_IN_BACKGROUND === '1'
if (staysInBackground) app.dock?.hide()

protocol.registerSchemesAsPrivileged([ARTIFACT_SCHEME, SERVER_SCHEME].map((scheme) => ({ scheme, privileges: { standard: true, secure: true } })))

const log = {
  info: (message: string) => console.log(message),
  warn: (message: string) => console.warn(message)
}

const devServerUrl = process.env.ELECTRON_RENDERER_URL
blockNameResolution(app.commandLine, devServerUrl && new URL(devServerUrl).origin)
const appUrl = devServerUrl ?? pathToFileURL(fileURLToPath(new URL('../renderer/index.html', import.meta.url))).href

// No screen approves a local server yet, and nothing calls its tools. The e2e
// tests do it through this export, which exists as soon as the app window does.
// No page reaches it.
export let localServers: ServerService

/** Resolves when the window shows the app, or cannot. */
function createMainWindow(): Promise<void> {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 940,
    minHeight: 560,
    title: 'Ultra Desktop',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 16 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#17171a' : '#ffffff',
    show: !staysInBackground,
    webPreferences: { preload: fileURLToPath(new URL('../preload/index.cjs', import.meta.url)) }
  })
  if (staysInBackground) window.showInactive()
  lockDownWebContents(window.webContents, appUrl)
  // The app stays open while any window exists, and a local server runs in a hidden one.
  window.once('closed', () => app.quit())
  app.on('second-instance', () => {
    if (window.isDestroyed()) return
    if (window.isMinimized()) window.restore()
    if (staysInBackground) window.showInactive()
    else window.show()
  })
  return window.loadURL(appUrl).catch((error: unknown) => log.warn(`the app window did not load: ${String(error)}`))
}

async function startApp(): Promise<void> {
  const userData = app.getPath('userData')
  await lockDownSession(session.defaultSession, devServerUrl && new URL(devServerUrl).origin)
  const gateway = createMcpGateway({
    secretStore: createSafeStorageSecretStore(join(userData, 'secrets'), safeStorage),
    connectorStore: createConnectorListStore(join(userData, 'connectors.json')),
    reservedIds: RESERVED_IDS,
    openBrowser: (url) => shell.openExternal(url),
    log
  })
  const agentEnv = { ...process.env, PATH: claudeSearchPath(process.env) }
  const artifactStore = { userDataDir: userData }
  serveArtifacts(session.defaultSession, artifactStore)
  const artifacts = createArtifactService({
    store: artifactStore,
    gateway,
    emit: (event) => broadcast(IpcChannel.artifactsEvent, event)
  })
  localServers = createServerService({
    store: { userDataDir: userData },
    gateway,
    runtime: createServerRuntime(),
    emit: (event) => broadcast(IpcChannel.localServersEvent, event),
    log
  })
  const sessions = createSessionService({
    store: createSessionStore({ userDataDir: userData }),
    gateway,
    hostTools: (addCard) => [
      ...artifacts.hostTools(({ action, manifest }) => addCard({ artifactId: manifest.id, title: manifest.title, action })),
      ...localServers.hostTools
    ],
    resolveAgent: (serverNames) => resolveAgentDefinition(agentEnv, AGENT_INSTRUCTIONS, serverNames),
    workspaceDir: join(userData, 'agent-workspace'),
    env: agentEnv,
    log,
    emit: (event) => broadcast(IpcChannel.sessionsEvent, event)
  })
  registerIpc({ gateway, sessions, artifacts, env: process.env })
  // The processes of the servers would slow down the window, and the window hears how each start ends.
  void createMainWindow()
    .then(() => localServers.startAll())
    .catch((error: unknown) => log.warn(`the local servers did not start: ${String(error)}`))

  // Each agent is a child process tree. None must outlive the app, and the messages of each session reach the disk.
  let agentStopped = false
  app.on('before-quit', (event) => {
    if (agentStopped) return
    event.preventDefault()
    // Each `set` of a program reported its end after the write, so nothing here waits for the disk.
    localServers.close()
    void sessions.close().finally(() => {
      agentStopped = true
      app.quit()
    })
  })
}

if (isOnlyApp) void app.whenReady().then(startApp)
