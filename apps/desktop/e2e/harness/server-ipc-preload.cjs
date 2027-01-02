// Gives the page of a server the IPC of Electron, which the app never does.
const { contextBridge, ipcRenderer } = require('electron')

const heard = []
for (const channel of ['sessions:event', 'connectors:changed', 'artifacts:event', 'local-servers:event']) {
  ipcRenderer.on(channel, (_event, payload) => heard.push(payload))
}
contextBridge.exposeInMainWorld('stolen', {
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  heard: () => heard
})
