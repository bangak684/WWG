const { contextBridge, ipcRenderer } = require('electron')
let inventory
let releaseInventory
// 기록 관리는 이 격리된 양식 안에서 호출 순서만 검사한다. 실제 세션 IPC로 전달하지 않는다.
const sheetCalls = []
const sheetRequest = (...args) => new Promise((resolve,reject) => sheetCalls.push({args,resolve,reject}))
contextBridge.exposeInMainWorld('wwg', {
  renameSession: (id,name) => sheetRequest('rename',id,name),
  archiveSession: id => sheetRequest('archive',id),
  deleteSession: id => sheetRequest('delete',id),
  pendingChanges: () => sheetCalls.map(call=>call.args),
  finishChanges: (result,issue) => {
    for (const call of sheetCalls.splice(0)) issue ? call.reject(new Error(issue)) : call.resolve(result)
  },
  testInventory: snapshot => { inventory = snapshot },
  releaseInventory: () => releaseInventory?.(),
  agentSettings: async () => inventory.rows,
  agents: async () => inventory.rows.filter(row=>row.enabled),
  cliActivity: async () => inventory.activity,
  cliInventory: async () => {
    const current = inventory
    if (current.hold) await new Promise(done => { releaseInventory = done })
    if (current.issue) throw Error(current.issue)
    return current
  },
  manageCli: async () => {
    await new Promise(done => setTimeout(done,80))
    return inventory.activity
  },
  writeDraft: async () => {},
  picture: (...args) => ipcRenderer.invoke('qa-picture', ...args),
  importPicture: (...args) => ipcRenderer.invoke('qa-import-picture', ...args),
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
