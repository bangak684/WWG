import { useState } from 'react'
import type { Role } from '../../shared/desk'
import { useStored } from './stored'
import { ConfirmButton } from './ConfirmButton'
import type { Team } from './deskHelpers'

export function Teams({ roles, apply, initial }: { roles: Role[]; apply: (team: Team) => void; initial: string[] }) {
  const [teams, save] = useStored<Team[]>('wwg.roleTeams', [])
  const [ids, setIds] = useState<string[]>(initial.length ? [...new Set(initial)] : roles.slice(0, 4).map((r) => r.id))
  const [name, setName] = useState('')
  const team = { name: name.trim(), ids }
  return <details className="desk-teams">
    <summary>역할 조합 · {teams.length}개 저장</summary>
    <p>같은 지시를 여러 역할에 나눠 준비합니다. 지시와 파일은 조합에 저장되지 않습니다.</p>
    {teams.map((t) => <div className="desk-line" key={t.name}>
      <button className="quiet" title={t.ids.map((id) => roles.find((r) => r.id === id)?.name ?? '삭제된 역할').join(' · ')} onClick={() => apply(t)}>{t.name}</button>
      <ConfirmButton label={t.name + ' 조합 삭제'} onConfirm={() => save(teams.filter((s) => s !== t))}>×</ConfirmButton>
    </div>)}
    {roles.map((r) => <label key={r.id}><input type="checkbox" checked={ids.includes(r.id)} disabled={!ids.includes(r.id) && ids.length >= 6}
      onChange={(e) => setIds(e.target.checked ? [...ids, r.id] : ids.filter((v) => v !== r.id))} />{r.name}</label>)}
    <input placeholder="조합 이름" aria-label="조합 이름" maxLength={30} value={name} onChange={(e) => setName(e.target.value)} />
    <div className="desk-line">
      <button className="button" disabled={!team.name || !ids.length || teams.length >= 24 || teams.some((t) => t.name === team.name)}
        onClick={() => { save([...teams, team]); setName('') }}>저장</button>
      <button className="button" disabled={!ids.length} onClick={() => apply(team)}>준비</button>
    </div>
  </details>
}
