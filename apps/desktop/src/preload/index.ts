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
  sessions: {
    list: () => ipcRenderer.invoke(IpcChannel.sessionsList),
    open: (id) => ipcRenderer.invoke(IpcChannel.sessionsOpen, id),
    openNew: () => ipcRenderer.invoke(IpcChannel.sessionsOpenNew),
    create: (text) => ipcRenderer.invoke(IpcChannel.sessionsCreate, text),
    send: (id, text) => ipcRenderer.invoke(IpcChannel.sessionsSend, id, text),
    stop: (id) => ipcRenderer.invoke(IpcChannel.sessionsStop, id),
    restart: (id) => ipcRenderer.invoke(IpcChannel.sessionsRestart, id),
    resolveApproval: (id, callId, decision) => ipcRenderer.invoke(IpcChannel.sessionsResolveApproval, id, callId, decision),
    rename: (id, title) => ipcRenderer.invoke(IpcChannel.sessionsRename, id, title),
    pin: (id, pinned) => ipcRenderer.invoke(IpcChannel.sessionsPin, id, pinned),
    archive: (id) => ipcRenderer.invoke(IpcChannel.sessionsArchive, id),
    unarchive: (id) => ipcRenderer.invoke(IpcChannel.sessionsUnarchive, id),
    delete: (id) => ipcRenderer.invoke(IpcChannel.sessionsDelete, id),
    search: (query) => ipcRenderer.invoke(IpcChannel.sessionsSearch, query),
    onEvent: (listener) => subscribe(IpcChannel.sessionsEvent, listener)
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
