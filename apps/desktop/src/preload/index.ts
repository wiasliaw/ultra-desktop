import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IpcChannel, type UltraApi } from '../shared/ultra-api'

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T) => listener(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const api: UltraApi = {
  checkClaudeStatus: () => ipcRenderer.invoke(IpcChannel.checkClaudeStatus),
  copyText: (text) => ipcRenderer.invoke(IpcChannel.copyText, text),
  connectors: {
    list: () => ipcRenderer.invoke(IpcChannel.connectorsList),
    add: (url) => ipcRenderer.invoke(IpcChannel.connectorsAdd, url),
    cancelAdd: () => ipcRenderer.invoke(IpcChannel.connectorsCancelAdd),
    reconnect: (id) => ipcRenderer.invoke(IpcChannel.connectorsReconnect, id),
    remove: (id) => ipcRenderer.invoke(IpcChannel.connectorsRemove, id),
    onChange: (listener) => subscribe(IpcChannel.connectorsChanged, listener)
  },
  chat: {
    getState: () => ipcRenderer.invoke(IpcChannel.chatGetState),
    send: (text) => ipcRenderer.invoke(IpcChannel.chatSend, text),
    stop: () => ipcRenderer.invoke(IpcChannel.chatStop),
    reset: () => ipcRenderer.invoke(IpcChannel.chatReset),
    resolveApproval: (callId, decision) => ipcRenderer.invoke(IpcChannel.chatResolveApproval, callId, decision),
    onEvent: (listener) => subscribe(IpcChannel.chatEvent, listener)
  },
  artifacts: {
    list: () => ipcRenderer.invoke(IpcChannel.artifactsList),
    open: (id) => ipcRenderer.invoke(IpcChannel.artifactsOpen, id),
    approve: (id, version, shown) => ipcRenderer.invoke(IpcChannel.artifactsApprove, id, version, shown),
    remove: (id) => ipcRenderer.invoke(IpcChannel.artifactsRemove, id),
    callTool: (id, connector, tool, args) => ipcRenderer.invoke(IpcChannel.artifactsCallTool, id, connector, tool, args),
    onEvent: (listener) => subscribe(IpcChannel.artifactsEvent, listener)
  },
  localServers: {
    onEvent: (listener) => subscribe(IpcChannel.localServersEvent, listener)
  }
}

contextBridge.exposeInMainWorld('ultra', api)
