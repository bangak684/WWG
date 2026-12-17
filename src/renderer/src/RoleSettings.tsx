import { useEffect, useState } from 'react'
import type { AgentChoice } from '../../shared/types'
import type { Role } from '../../shared/desk'
import { errorText } from './chatLogic'
import { ConfirmButton } from './ConfirmButton'

export function RoleSettings({ agents }: { agents: AgentChoice[] }) {
  const [roles, setRoles] = useState<Role[]>([])
  const [draft, setDraft] = useState<Role>()
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const choose = (value?: Role) => { setDraft(value); setSaved(false); setError('') }
  useEffect(() => {
    let active = true
    window.wwg.desk({ type: 'list' }).then((s) => {
      if (active) { setRoles(s.roles); choose(s.roles[0]) }
    }, (e) => { if (active) setError(errorText(e)) })
    return () => { active = false }
  }, [])
  const write = async (next: Role[], id?: string) => {
    setBusy(true)
    try {
      const data = await window.wwg.desk({ type: 'roles', roles: next })
      setRoles(data.roles)
      choose(data.roles.find((r) => r.id === id) ?? data.roles[0])
      setSaved(true)
    } catch (e) { setError(errorText(e)) }
    finally { setBusy(false) }
  }
  const editing = !!draft && roles.some((r) => r.id === draft.id)
  const available = agents.some((a) => a.id === draft?.agent)
  return <div className="role-settings">
    <p className="none">한 CLI에 여러 역할을 만들 수 있습니다. 대화창의 작업 나누기나 ChatGPT에서 역할을 지정하면 새 하위 세션에 역할 지침과 작업 내용을 함께 보냅니다. 역할 지침은 파일 권한을 제한하지 않습니다.</p>
    <div className="role-options">
      {roles.map((r) => <button className="button" key={r.id} disabled={busy} aria-pressed={r.id === draft?.id} onClick={() => choose(r)}>{r.name}</button>)}
      <button className="button" disabled={busy || roles.length >= 32} onClick={() => choose({ id: crypto.randomUUID(), agent: agents[0]?.id ?? '', name: '', model: '', instructions: '', effort: '' })}>＋ 새 역할</button>
    </div>
    {draft && <form className="form" onSubmit={(e) => {
      e.preventDefault()
      if (!busy && available) void write(editing ? roles.map((r) => r.id === draft.id ? draft : r) : [...roles, draft], draft.id)
    }}>
      <label><span>역할 이름</span><input required value={draft.name} maxLength={48} placeholder="예: 접근성 검토" onChange={(e) => choose({ ...draft, name: e.target.value })} /></label>
      <label><span>담당 CLI</span><select value={draft.agent} onChange={(e) => choose({ ...draft, agent: e.target.value, model: '', effort: '' })}>
        {!available && <option value={draft.agent} disabled>사용 가능한 CLI를 선택하세요</option>}
        {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select></label>
      <label><span>역할 지침</span><textarea required rows={5} maxLength={4000} value={draft.instructions} placeholder="책임 범위와 기대하는 결과를 적으세요." onChange={(e) => choose({ ...draft, instructions: e.target.value })} /></label>
      <label><span>모델 ID</span><input maxLength={180} value={draft.model} placeholder="CLI 기본값" onChange={(e) => choose({ ...draft, model: e.target.value })} /></label>
      <label><span>추론 강도</span><input maxLength={32} value={draft.effort} placeholder="CLI 기본값" onChange={(e) => choose({ ...draft, effort: e.target.value })} /></label>
      <div className="role-options">
        <button type="submit" className="button button-primary" disabled={busy || !available || !draft.name.trim() || !draft.instructions.trim()}>역할 저장</button>
        {editing && <ConfirmButton key={draft.id} label="저장된 역할 삭제" onConfirm={() => { if (!busy) void write(roles.filter((r) => r.id !== draft.id)) }}>역할 삭제</ConfirmButton>}
        {saved && <span role="status">저장했습니다</span>}
      </div>
    </form>}
    {error && <p role="alert" className="desk-error">{error}</p>}
  </div>
}
