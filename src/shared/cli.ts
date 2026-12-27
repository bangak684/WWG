import type { AgentInput } from './agents'

// 연결 결과와 그때 읽은 모델 목록에 같은 유효 시간을 적용한다.
export const CLI_CHECK_LIFETIME = 5 * 60_000
export function freshCliCheck(checkedAt: number, now: number) {
  const age = now - checkedAt
  return age >= 0 && age < CLI_CHECK_LIFETIME
}

// 상태 확인과 세션의 모델 메뉴에서 같은 식별자와 표시 이름을 사용한다.
export const validCliLabel = (value: unknown): value is string =>
  typeof value === 'string' && !!value.replace(/[\s\p{Cf}]/gu, '') &&
  !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(value)

export function validModelList(models: unknown) {
  if (!Array.isArray(models)) return false
  const values = new Set<string>()
  for (const model of models) {
    if (!model || typeof model !== 'object' || Array.isArray(model) ||
        !validCliLabel(model.value) || values.has(model.value) || !validCliLabel(model.displayName) ||
        (model.resolvedModel !== undefined && !validCliLabel(model.resolvedModel)) ||
        [model.supportsFastMode, model.supportsAutoMode].some(v => v !== undefined && typeof v !== 'boolean')) return false
    values.add(model.value)
    if (model.effortChoices !== undefined) {
      if (!Array.isArray(model.effortChoices)) return false
      const levels = new Set<string>()
      for (const choice of model.effortChoices) {
        if (!validCliLabel(choice?.value) || levels.has(choice.value) || !validCliLabel(choice.displayName)) return false
        levels.add(choice.value)
      }
    }
  }
  return true
}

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
