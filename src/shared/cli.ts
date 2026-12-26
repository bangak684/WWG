import type { AgentInput } from './agents'

export type CliInstaller = 'npm' | 'Homebrew' | '자체 업데이트' | '직접 관리'
export type CliInstallation = {
  id: string
  path: string | null
  // 공용 실행기를 찾았다는 사실만으로 본체 설치나 지정 패키지의 버전을 확정할 수 없다.
  installation?: 'installed' | 'runner' | 'missing'
  version?: string
  versionSource?: 'cli' | 'package' | 'path'
  versionIssue?: string
  runner?: 'npx' | 'uvx'
  package?: string
  source: CliInstaller
  update: boolean
  updateCommand?: string
  uninstall: boolean
  trash?: 'link' | 'file'
  note?: string
  busy: boolean
  // 설치 여부와 별개로 사용자가 직접 실행한 마지막 연결 확인 결과다.
  connection?: CliCheck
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
export type CliCheck = Pick<CliResult, 'message' | 'login' | 'modelCount'> & {
  state: 'connected' | 'login' | 'failed'
  auth?: 'authenticated' | 'login' | 'unknown'
  authMessage?: string
  checkedAt: number
}
export type CliActivity = {
  action?: CliAction
  current?: string
  currentId?: string
  phase?: string
  total: number
  results: CliResult[]
  busyIds?: string[]
}
export type CliInventory = {
  installed: CliInstallation[]
  candidates: CliCandidate[]
  providers: ProviderCandidate[]
  activity: CliActivity
}
