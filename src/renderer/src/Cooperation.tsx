import { useState } from 'react'
import { MAX_JOBS, OUTCOMES, STAGES, STATUSES, ended, type DeskAction, type DeskSnapshot, type Job } from '../../shared/desk'
import type { AgentChoice, SessionView } from '../../shared/types'
import { useStored } from './stored'
import { agentName, folderName } from './workspace'
import { useTeamDraft } from './Chat'
import { Glyph } from './Mark'
import { RequestCard } from './RequestCard'
import { TurnMeter } from './TurnMeter'

const slots = [['build', '구현'], ['review', '코드 검토'], ['test', '테스트']] as const
const defaults = { build: 'build', review: 'review', test: 'qa', limit: 1 }

export function TeamSetup({ view, data, agents, roles, busy, start }: {
  view: SessionView; data?: DeskSnapshot; agents: AgentChoice[]; roles: () => void; busy: boolean
  start: (input: Extract<DeskAction, {type: 'team'}>) => Promise<boolean>
}) {
  const [setup, choose] = useStored('wwg.teamSetup', defaults)
  const [submitting, setSubmitting] = useState(false)
  const { text, edit, attached, clear, locked } = useTeamDraft(view.key)
  const enabled = (id: string) => agents.some(a => a.id === id)
  const options = data?.roles ?? []
  const valid = slots.every(([key]) => options.some(r => r.id === setup[key] && enabled(r.agent)))
  const problem = !data ? '역할을 불러오고 있습니다.' :
    !valid ? '사용할 수 있는 역할을 선택하세요.' :
    new Set(slots.map(([key]) => setup[key])).size !== 3 ? '구현, 검토, 테스트에 서로 다른 역할을 지정하세요.' :
    (data.active + 2 > MAX_JOBS) ? '협업에 필요한 두 자리가 비면 시작할 수 있습니다.' :
    view.state === 'requires_action' || view.state === 'running' || view.teamId ? '진행 중인 작업이 끝나면 시작할 수 있습니다.' :
    attached ? '첨부가 포함된 초안입니다. 첨부를 빼고 프로젝트 안의 파일 경로를 적어 주세요.' :
    text.length > 16000 ? '목표를 16,000자 이내로 줄여 주세요.' : ''
  const launch = async () => {
    if (problem || !text.trim() || submitting || busy || locked) return
    setSubmitting(true)
    try { if (await start({ type: 'team', ...setup, key: view.key, prompt: text })) clear() }
    finally { setSubmitting(false) }
  }
  return <>
    <div className="desk-pane team-setup">
      <div className="desk-line"><h3>자동 협업</h3><button className="quiet" onClick={roles}>역할 설정 <Glyph name="arrowUpRight" size={12} /></button></div>
      <p className="team-brief">{agentName(view.agent, agents)}가 계획을 세우고 결과를 정리합니다. 구현이 끝나면 두 에이전트가 같은 폴더에서 각각 검토하고 테스트합니다.</p>
      <div className="team-folder" title={view.dir}><Glyph name="folder" size={13} />{folderName(view.dir)}{view.worktree && ' · ' + view.worktree.branch}</div>
      <label className="desk-field">함께 해결할 일
        <textarea aria-label="협업 목표" maxLength={16000} disabled={busy || locked} value={text} autoFocus
          placeholder="원하는 결과와 확인할 조건을 적으세요." onChange={e => edit(e.target.value)} />
      </label>
      <div className="team-roles">
        {slots.map(([key, label]) => <label key={key} className="desk-field">{label}
          <select aria-label={label + ' 역할'} value={setup[key]} disabled={busy} onChange={e => choose({ ...setup, [key]: e.target.value })}>
            {!options.some(r => r.id === setup[key]) && <option value={setup[key]} disabled>역할 선택</option>}
            {options.map(r => <option key={r.id} value={r.id} disabled={!enabled(r.agent)}>{r.name} · {agentName(r.agent, agents)}{r.model && ' · ' + r.model}</option>)}
          </select>
        </label>)}
        <label className="desk-field">자동 재수정
          <select aria-label="자동 재수정" value={setup.limit} disabled={busy} onChange={e => choose({ ...setup, limit: Number(e.target.value) })}>
            <option value="0">하지 않음</option><option value="1">최대 1회</option><option value="2">최대 2회</option>
          </select>
        </label>
      </div>
      <small>결함이 발견되면 같은 구현자에게 의견을 돌려보냅니다. 승인은 평소처럼 직접 확인하고, 판정이 불분명하면 자동 수정을 멈춥니다.</small>
    </div>
    <footer>
      <small role="status">{problem || '에이전트 요청 ' + (setup.limit ? '5~' + (5 + setup.limit * 3) : '5') + '회 · 선택한 계정의 사용량이 차감될 수 있습니다.'}</small>
      <button className="button button-primary" disabled={busy || submitting || locked || !!problem || !text.trim()} onClick={() => void launch()}>
        <Glyph name="play" size={12} />협업 시작</button>
    </footer>
  </>
}

export function teamLabel(job: Job) {
  if (!job.team) return ''
  const { stage, round, outcome } = job.team
  if (outcome) return OUTCOMES[outcome]
  if (ended(job.status)) return STATUSES[job.status]
  if (job.status === 'waiting') return '승인·답변 필요'
  return (round ? round + '차 수정 · ' : '') + (stage === 'review' ? '검토와 테스트' : STAGES[stage])
}

export function TeamTimeline({ root, jobs, views, open }: {
  root: Job; jobs: Job[]; views: Record<string, SessionView>; open: (step: Job) => void
}) {
  return <div className="team-progress" aria-label="협업 진행 상황">
    <div className="desk-line" role="status"><strong>{teamLabel(root)}</strong><small>재수정 {root.team?.round} / {root.team?.limit}회</small></div>
    {jobs.filter(j => j.group === root.id && j.step).map(j => {
      const view = j.key && views[j.key]
      const stage = STAGES[j.step!.stage]
      const decision = j.step!.verdict
      const status = decision === 'pass' ? '통과' : decision === 'fix' ? '수정 요청' : decision === 'blocked' ? '확인 필요' : STATUSES[j.status]
      const color = decision && decision !== 'pass' ? 'waiting' : j.status
      return <div className="team-step" key={j.id}>
        <button className="quiet" onClick={() => open(j)}>
          <span>{j.step!.round && !['report','fix'].includes(j.step!.stage) ? j.step!.round + '차 · ' : ''}{stage}{j.step!.stage === 'fix' && ' ' + j.step!.round + '회차'}</span>
          {j.roleName !== stage && <small>{j.roleName}</small>}<span className={'desk-status is-' + color}>{status}</span>
          <Glyph name="chevronRight" size={12} />
        </button>
        {view && !ended(j.status) && view.turnId && (view.state === 'running' || view.state === 'requires_action') &&
          <TurnMeter key={view.turnId} id={view.turnId} view={view} compact />}
        {view && !ended(j.status) && view.pending.map(p => <RequestCard key={p.id} request={p} sessionKey={view.key} />)}
      </div>
    })}
  </div>
}
