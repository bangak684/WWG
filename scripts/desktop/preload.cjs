const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('wwg', {
  writeDraft: async () => {},
  cliModels: (...args) => ipcRenderer.invoke('wwg:cliModels', ...args),
  setPermissionMode: (...args) => ipcRenderer.invoke('wwg:setPermissionMode', ...args),
  teamHistory: id => ipcRenderer.invoke('wwg:teamHistory', id),
  openTeamMember: id => ipcRenderer.invoke('wwg:openTeamMember', id),
  send: (...args) => ipcRenderer.invoke('wwg:send', ...args),
  followup: (...args) => ipcRenderer.invoke('wwg:followup', ...args),
  interrupt: key => ipcRenderer.invoke('wwg:interrupt', key),
  answer: (...args) => ipcRenderer.invoke('wwg:answer', ...args),
  onTestTeam: receive => ipcRenderer.on('test-team', (_, sample) => receive(sample)),
  reconnect: key => ipcRenderer.invoke('reconnect', key),
  processSample: key => ipcRenderer.invoke('sample', key),
})
