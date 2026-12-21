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

export function permissionLocked(view: SessionView) {
  return !!((view.teamId && (view.teamRole !== 'worker' || !view.turnId)) || view.changingMode || view.outbox?.delivering)
}

function codexMode(view: SessionView) {
  return view.agent === 'codex' || view.permissionChoices?.includes('readOnly')
}

function modeLabel(view: SessionView, mode: string | null) {
  if (mode === 'default' && codexMode(view)) return '작업 공간'
  return mode && Object.hasOwn(labels, mode) ? labels[mode as PermissionModeChoice] : mode ?? '설정 기본값'
}

export function permissionTiming(view: SessionView) {
  if (view.changingMode) return '권한 변경 중…'
  if (view.turnPermissionMode !== undefined) {
    return '현재 작업은 ' + modeLabel(view, view.turnPermissionMode) + ' · 작업 종료 후 ' + modeLabel(view, view.permissionMode)
  }
  return null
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
  const codex = codexMode(view)
  const current = modes.find(mode => mode === view.permissionMode)
  const high = [view.permissionMode, view.turnPermissionMode].some(mode => mode === 'fullAccess' || mode === 'allowAll')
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
  const title = changing ? '권한 변경 중…' : view.teamRole === 'reviewer' ? '독립 검토 중에는 권한을 바꿀 수 없습니다.'
    : view.teamId && view.teamRole !== 'worker' ? '담당자 세션을 열면 해당 CLI의 권한을 변경할 수 있습니다.'
    : view.outbox?.delivering ? '대기 메시지를 전송하고 있습니다.'
    : [view.teamId && '이 담당자의 세션에만 적용합니다.', permissionTiming(view), current ? descriptions[current] : '이 대화의 권한 모드 선택',
      view.pending.length ? '이미 표시된 승인 요청과 질문에는 직접 응답하세요.' : null].filter(Boolean).join('\n')
  const change = async (mode: PermissionModeChoice) => {
    setChanging(true)
    onError(null)
    try { await window.wwg.setPermissionMode(view.key, mode) }
    catch (e) { onError(errorText(e)) }
    finally { setChanging(false) }
  }
  const select = <select id={inline ? undefined : 'rail-mode'} aria-label="대화 권한" title={title} data-high={high}
    disabled={disabled || changing || permissionLocked(view)} value={current ?? ''} onChange={e => void change(e.target.value as PermissionModeChoice)}>
    {!current && <option value="" disabled>{view.permissionMode ?? '설정 기본값'}</option>}
    {modes.map(mode => <option key={mode} value={mode} title={descriptions[mode]}>{modeLabel(view, mode)}</option>)}
  </select>
  return inline ? <label className="composer-effort composer-permission" data-high={high} title={title}>
    <Glyph name="shield" size={13}/>{select}
  </label> : select
}
