import { useState } from 'react'
import { CLAUDE, type ModelChoice, type PermissionModeChoice, type SessionView } from '../../shared/types'
import { errorText, findModel } from './chatLogic'
import { Glyph } from './Mark'

const labels: Record<PermissionModeChoice, string> = {
  default: '수동 승인', acceptEdits: '편집 자동 승인', plan: '계획', auto: '자동 승인',
  readOnly: '읽기 전용', autoApprove: '자동 승인', fullAccess: '풀 액세스', allowAll: '모두 승인',
}

export function permissionChoices(view: SessionView, models: ModelChoice[]): PermissionModeChoice[] {
  if (view.agent !== CLAUDE) return view.permissionChoices ?? (view.planMode ? ['default','plan'] : [])
  const current = findModel(models, view.model) ?? findModel(models, 'default')
  const modes: PermissionModeChoice[] = ['default', 'acceptEdits', 'plan']
  if (current?.supportsAutoMode) modes.push('auto')
  modes.push('fullAccess')
  return modes
}

type Props = {
  view: SessionView
  models: ModelChoice[]
  inline?: boolean
  disabled?: boolean
  onError: (message: string | null) => void
}
export function PermissionSelect({ view, models, inline, disabled, onError }: Props) {
  const [changing, setChanging] = useState(false)
  const modes = permissionChoices(view, models)
  if (!modes.length) return null
  const codex = view.agent === 'codex' || modes.includes('readOnly')
  const current = modes.find(mode => mode === view.permissionMode)
  const high = current === 'fullAccess' || current === 'allowAll'
  const locked = !!view.teamId || !!view.outbox || view.state === 'running' || view.state === 'requires_action' || view.tasks.some(t => t.status === 'running')
  const label = (m: PermissionModeChoice) => m === 'default' && codex ? '작업 공간' : labels[m]
  const descriptions: Record<PermissionModeChoice,string> = {
    default: codex ? '작업 공간에서 수정하고 외부 쓰기와 네트워크 접근은 확인합니다.' : '저장된 규칙과 CLI 자체 권한을 따르고 추가 권한은 직접 확인합니다.',
    readOnly: '파일 수정과 네트워크 접근 전에 승인을 요청합니다.',
    acceptEdits: 'Claude가 파일 편집을 자동 승인합니다.',
    auto: 'Claude의 자동 판단으로 도구 요청을 검토합니다.',
    autoApprove: codex ? 'Codex가 요청을 자동 검토하고 필요하면 직접 확인합니다.' : 'WWG가 위험 규칙에 해당하는 요청은 묻고 그 외의 요청은 자동 승인합니다.',
    fullAccess: '작업 폴더 밖의 파일 변경, 명령 실행과 네트워크 접근까지 허용할 수 있습니다.',
    allowAll: 'WWG에 온 도구 요청을 위험한 작업까지 자동 승인합니다. CLI 자체 제한은 유지됩니다.',
    plan: '계획을 먼저 세웁니다.',
  }
  const title = changing ? '권한 변경 중…' : locked ? '작업을 마친 뒤 권한을 변경할 수 있습니다.' : current ? descriptions[current] : '이 대화의 권한 모드 선택'
  const change = async (mode: PermissionModeChoice) => {
    setChanging(true)
    onError(null)
    try { await window.wwg.setPermissionMode(view.key, mode) }
    catch (e) { onError(errorText(e)) }
    finally { setChanging(false) }
  }
  const select = <select id={inline ? undefined : 'rail-mode'} aria-label="대화 권한" title={title} data-high={high}
    disabled={disabled || changing || locked} value={current ?? ''} onChange={e => void change(e.target.value as PermissionModeChoice)}>
    {!current && <option value="" disabled>{view.permissionMode ?? '설정 기본값'}</option>}
    {modes.map(mode => <option key={mode} value={mode} title={descriptions[mode]}>{label(mode)}</option>)}
  </select>
  return inline ? <label className="composer-effort composer-permission" data-high={high} title={title}>
    <Glyph name="shield" size={13}/>{select}
  </label> : select
}
