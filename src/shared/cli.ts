import type { AgentInput } from './agents'

export type CliInstaller = 'npm' | 'Homebrew' | '자체 업데이트' | '직접 관리'
export type CliInstallation = {
  id: string
  path: string | null
  version?: string
  package?: string
  source: CliInstaller
  update: boolean
  updateCommand?: string
  uninstall: boolean
  trash?: 'link' | 'file'
  note?: string
  busy: boolean
}
export type CliCandidate = AgentInput & {
  path: string | null
  presetId?: string
  registered?: string
  hidden?: boolean
  manual?: boolean
  connectPath?: boolean
}
export type ProviderCandidate = CliCandidate & { catalogId: string; runner?: 'npx' | 'uvx' }
export type CliRequest =
  | [action: 'connect' | 'update' | 'uninstall' | 'trash' | 'hide' | 'restore', id: string]
  | [action: 'updateAll']
  | [action: 'updateSelected' | 'checkSelected', ids: string[]]
export type CliAction = CliRequest[0]
export type CliResult = {
  id: string
  name: string
  state: 'updated' | 'current' | 'removed' | 'skipped' | 'failed' | 'canceled' | 'restored' | 'connected' | 'login'
  message: string
  login?: string
  modelCount?: number
}
export type CliActivity = {
  action?: CliAction
  current?: string
  currentId?: string
  phase?: string
  total: number
  results: CliResult[]
}
export type CliInventory = {
  installed: CliInstallation[]
  candidates: CliCandidate[]
  providers: ProviderCandidate[]
  activity: CliActivity
}
