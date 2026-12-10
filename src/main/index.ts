import { app, BrowserWindow } from 'electron'
import { fileURLToPath } from 'node:url'
import { userDataOverride } from './user-data'

const userDataDir = userDataOverride(process.env)
if (userDataDir) {
  app.setPath('userData', userDataDir)
}

function createMainWindow(): void {
  const window = new BrowserWindow({ width: 1024, height: 768, title: 'Ultra Desktop' })
  const devServerUrl = process.env.ELECTRON_RENDERER_URL
  if (devServerUrl) {
    void window.loadURL(devServerUrl)
  } else {
    void window.loadFile(fileURLToPath(new URL('../renderer/index.html', import.meta.url)))
  }
}

void app.whenReady().then(createMainWindow)
