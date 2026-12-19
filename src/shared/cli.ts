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
export type CliAction = 'connect' | 'update' | 'updateAll' | 'uninstall' | 'trash' | 'hide' | 'restore'
export type CliResult = {
  id: string
  name: string
  state: 'updated' | 'current' | 'removed' | 'skipped' | 'failed' | 'canceled' | 'restored'
  message: string
}
export type CliActivity = {
  action?: CliAction
  current?: string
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
