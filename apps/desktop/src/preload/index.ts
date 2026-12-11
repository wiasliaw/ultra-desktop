import { contextBridge, ipcRenderer } from 'electron'
import { IpcChannel, type UltraApi } from '../shared/ultra-api'

const api: UltraApi = {
  checkClaudeStatus: () => ipcRenderer.invoke(IpcChannel.checkClaudeStatus),
  copyText: (text) => ipcRenderer.invoke(IpcChannel.copyText, text)
}

contextBridge.exposeInMainWorld('ultra', api)
