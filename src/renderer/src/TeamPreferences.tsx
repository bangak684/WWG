import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { DEFAULT_TEAM, mayDelegate, restoredTeams, type TeamSettings } from '../../shared/team-settings'
import type { SessionView } from '../../shared/types'
import { Glyph } from './Mark'
import { useStored } from './stored'

function usePreferences() {
  const [automatic, setAutomatic] = useStored('wwg.teamAuto', true)
  const [parallel, setParallel] = useStored('wwg.teamParallel', DEFAULT_TEAM.parallel)
  const [limit, setLimit] = useStored('wwg.teamRepairs', DEFAULT_TEAM.limit)
  const [advisor, setAdvisor] = useStored('wwg.teamAdvisor', DEFAULT_TEAM.advisor)
  const [backup, setBackup] = useStored('wwg.teamBackup', DEFAULT_TEAM.backup)
  const [overrides, store] = useStored<TeamSettings['overrides']>('wwg.teamRoutes', {})
  const settings = useMemo(() => restoredTeams({ parallel,limit,advisor,backup,overrides }),[parallel,limit,advisor,backup,overrides])
  const recovered = settings.parallel !== parallel || settings.limit !== limit ||
    Object.keys(settings.overrides).length !== Object.keys(overrides).length
  const save = (edit: (current: TeamSettings['overrides']) => TeamSettings['overrides']) =>
    store(current => edit(restoredTeams({ ...settings,overrides:current }).overrides))
  return {
    automatic, setAutomatic, settings, recovered,
    setParallel, setLimit, setAdvisor, setBackup, save,
  }
}
const Preferences = createContext<ReturnType<typeof usePreferences> | null>(null)

export function TeamPreferences({ children }: { children: ReactNode }) {
  return <Preferences.Provider value={usePreferences()}>{children}</Preferences.Provider>
}

export function useTeamPreferences() {
  const prefs = useContext(Preferences)
  if (!prefs) throw new Error('협업 설정을 불러올 수 없습니다.')
  return prefs
}

export function TeamMode({ view, expanded, onSettings, busy }: {
  view: SessionView; expanded: boolean; onSettings: () => void; busy: boolean
}) {
  const { automatic, setAutomatic } = useTeamPreferences()
  const restricted = !mayDelegate(view)
  const help = restricted ? '계획·읽기 전용 모드에서는 직접 응답합니다.' : automatic
    ? '필요할 때만 AI가 팀을 꾸립니다. 이 Mac의 일반 대화에 적용되며 참여한 CLI마다 사용량이 발생할 수 있습니다.'
    : '일반 대화에서 AI가 직접 응답합니다. 이 설정은 이 Mac의 다른 대화에도 적용됩니다.'
  return <div className="team-mode" title={help}>
    <Glyph name="users" size={13} />
    <select aria-label="대화 처리 방식" disabled={busy || restricted} value={automatic && !restricted ? 'auto' : 'solo'}
      onChange={e => setAutomatic(e.target.value === 'auto')}>
      <option value="auto">AI 자동</option>
      <option value="solo">단독</option>
    </select>
    <button type="button" className="icon-button" title="팀 구성 설정" aria-label="팀 구성 설정"
      aria-expanded={expanded} disabled={busy} onClick={onSettings}><Glyph name="sliders" size={13} /></button>
  </div>
}
