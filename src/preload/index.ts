import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { DEFAULT_LOOK, isLook } from '../shared/themes'
import type { WwgApi, WwgEvent } from '../shared/types'

const call = (name: string) => (...args: unknown[]) => ipcRenderer.invoke(`wwg:${name}`, ...args)

// 메인 프로세스가 창을 만들 때 인자로 넘긴 모양 설정
function initialLook() {
  try {
    const v: unknown = JSON.parse(process.argv.find((a) => a.startsWith('--wwg-look='))?.slice('--wwg-look='.length) ?? '')
    return isLook(v) ? v : DEFAULT_LOOK
  } catch {
    return DEFAULT_LOOK
  }
}

// 화면에는 이 메서드들만 내준다. ipcRenderer 자체는 내주지 않는다.
const api: WwgApi = {
  appUpdate: call('appUpdate'),
  checkAppUpdate: call('checkAppUpdate'),
  setUpdateChannel: call('setUpdateChannel'),
  downloadAppUpdate: call('downloadAppUpdate'),
  restartForUpdate: call('restartForUpdate'),
  onAppUpdate: (cb) => {
    const listener = (_event: unknown, state: import('../shared/app-update').AppUpdate) => cb(state)
    ipcRenderer.on('wwg:appUpdateChanged', listener)
    return () => { ipcRenderer.removeListener('wwg:appUpdateChanged', listener) }
  },
  storageState: call('storageState'),
  changeStorage: call('changeStorage'),
  migrateProviderKey: call('migrateProviderKey'),
  savedDrafts: call('savedDrafts'),
  writeDraft: call('writeDraft'),
  imageConnection: call('imageConnection'),
  desk: call('desk'),
  teamPlan: call('teamPlan'),
  openTeamMember: call('openTeamMember'),
  teamHistory: call('teamHistory'),
  deskPicture: call('deskPicture'),
  deskFiles: call('deskFiles'),
  onDesk: (cb) => {
    const listener = (_event: unknown, n: number) => cb(n)
    ipcRenderer.on('wwg:deskChanged', listener)
    return () => { ipcRenderer.removeListener('wwg:deskChanged', listener) }
  },
  picture: call('picture'),
  importPicture: call('importPicture'),
  revealLink: call('revealLink'),
  awakeMode: call('awakeMode'),
  onAwake: (cb) => {
    const listener = (_event: unknown, mode: import('../shared/multi').SleepMode) => cb(mode)
    ipcRenderer.on('wwg:awake', listener)
    return () => { ipcRenderer.removeListener('wwg:awake', listener) }
  },
  diagnostics: call('diagnostics'),
  clearDiagnostics: call('clearDiagnostics'),
  workspaces: call('workspaces'),
  addWorkspace: call('addWorkspace'),
  removeWorkspace: call('removeWorkspace'),
  openWorkspace: call('openWorkspace'),
  sessions: call('sessions'),
  agents: call('agents'),
  cliInventory: call('cliInventory'),
  revealCli: call('revealCli'),
  cliActivity: call('cliActivity'),
  manageCli: call('manageCli'),
  agentSettings: call('agentSettings'),
  saveAgent: call('saveAgent'),
  setAgentEnabled: call('setAgentEnabled'),
  removeAgent: call('removeAgent'),
  open: call('open'),
  openSubagent: call('openSubagent'),
  stageImage: call('stageImage'),
  discardImages: call('discardImages'),
  send: call('send'),
  followup: call('followup'),
  pathForFile: (file) => webUtils.getPathForFile(file),
  interrupt: call('interrupt'),
  reconnect: call('reconnect'),
  unloadWorkers: call('unloadWorkers'),
  processSample: call('processSample'),
  answer: call('answer'),
  removeAllowRule: call('removeAllowRule'),
  models: call('models'),
  setModel: call('setModel'),
  setEffort: call('setEffort'),
  setPermissionMode: call('setPermissionMode'),
  setFastMode: call('setFastMode'),
  providers: call('providers'),
  saveProvider: call('saveProvider'),
  removeProvider: call('removeProvider'),
  setFolderProvider: call('setFolderProvider'),
  setProvider: call('setProvider'),
  setAgent: call('setAgent'),
  removeWorktree: call('removeWorktree'),
  mergeWorktree: call('mergeWorktree'),
  renameSession: call('renameSession'),
  archiveSession: call('archiveSession'),
  archived: call('archived'),
  restoreSession: call('restoreSession'),
  deleteSession: call('deleteSession'),
  pushWorktree: call('pushWorktree'),
  rewindFiles: call('rewindFiles'),
  fork: call('fork'),
  look: initialLook(),
  setLook: call('setLook'),
  compactSettings: call('compactSettings'),
  setCompactSettings: call('setCompactSettings'),
  setBadge: call('setBadge'),
  cliModels: call('cliModels'),
  modelSettings: call('modelSettings'),
  setModelSettings: call('setModelSettings'),
  multiSettings: call('multiSettings'),
  setMultiSettings: call('setMultiSettings'),
  subagentSettings: call('subagentSettings'),
  setSubagentSettings: call('setSubagentSettings'),
  schedules: call('schedules'),
  addSchedule: call('addSchedule'),
  removeSchedule: call('removeSchedule'),
  setScheduleEnabled: call('setScheduleEnabled'),
  runScheduleNow: call('runScheduleNow'),
  library: call('library'),
  installLibrary: call('installLibrary'),
  removeLibrary: call('removeLibrary'),
  coralState: call('coralState'),
  coralConnect: call('coralConnect'),
  quotaEnabled: call('quotaEnabled'),
  limits: call('limits'),
  usage: call('usage'),
  diff: call('diff'),
  onEvent: (cb) => {
    const listener = (_event: unknown, e: WwgEvent) => cb(e)
    ipcRenderer.on('wwg:event', listener)
    return () => {
      ipcRenderer.removeListener('wwg:event', listener)
    }
  },
}

contextBridge.exposeInMainWorld('wwg', api)
