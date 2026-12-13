import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { WwgApi, WwgEvent } from '../shared/types'

const call = (name: string) => (...args: unknown[]) => ipcRenderer.invoke(`wwg:${name}`, ...args)

// 화면에는 이 메서드들만 내준다. ipcRenderer 자체는 내주지 않는다.
const api: WwgApi = {
  workspaces: call('workspaces'),
  addWorkspace: call('addWorkspace'),
  removeWorkspace: call('removeWorkspace'),
  sessions: call('sessions'),
  agents: call('agents'),
  open: call('open'),
  send: call('send'),
  pathForFile: (file) => webUtils.getPathForFile(file),
  interrupt: call('interrupt'),
  answer: call('answer'),
  removeAllowRule: call('removeAllowRule'),
  models: call('models'),
  setModel: call('setModel'),
  setPermissionMode: call('setPermissionMode'),
  providers: call('providers'),
  saveProvider: call('saveProvider'),
  removeProvider: call('removeProvider'),
  setFolderProvider: call('setFolderProvider'),
  setProvider: call('setProvider'),
  removeWorktree: call('removeWorktree'),
  mergeWorktree: call('mergeWorktree'),
  pushWorktree: call('pushWorktree'),
  rewindFiles: call('rewindFiles'),
  fork: call('fork'),
  compactSettings: call('compactSettings'),
  setCompactSettings: call('setCompactSettings'),
  schedules: call('schedules'),
  addSchedule: call('addSchedule'),
  removeSchedule: call('removeSchedule'),
  setScheduleEnabled: call('setScheduleEnabled'),
  runScheduleNow: call('runScheduleNow'),
  library: call('library'),
  installLibrary: call('installLibrary'),
  removeLibrary: call('removeLibrary'),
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
