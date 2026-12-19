import { createContext, useContext, type ReactNode } from 'react'
import { ended, OUTCOMES, STAGES, STATUSES, WORKERS, type Job, type TeamBoard } from '../../shared/desk'
import type { SessionView } from '../../shared/types'
import { Glyph } from './Mark'

// 리드가 반환한 JSON은 해당 대화의 작업 기록과 일치할 때만 목록으로 표시한다.
export const LeadPlans = createContext<ReadonlyMap<string, TeamBoard>>(new Map())
export function plansFor(jobs: Job[], key: string, sessionId: string | null) {
  const boards = new Map<string, TeamBoard>()
  const byGroup = new Map<string, TeamBoard>()
  for (const job of jobs) {
    if (job.team?.board?.tasks.length && !job.team.board.notice &&
      (job.key === key || (sessionId && job.sessionId === sessionId))) byGroup.set(job.id, job.team.board)
  }
  for (const job of jobs) {
    const board = byGroup.get(job.group)
    if (board && job.step?.stage === 'plan' && job.answer) boards.set(job.answer.trim(), board)
  }
  return boards
}

export function PlanReply({ text, children }: { text: string; children: ReactNode }) {
  const board = useContext(LeadPlans).get(text.trim())
  if (!board) return children
  return <div className="lead-plan">
    <strong>리드가 작업 {board.tasks.length}개를 배정했습니다.</strong>
    <ol>{board.tasks.map(t => <li key={t.id}>
      <strong>{t.title}</strong> · {WORKERS[t.kind]}
      <div>{t.task}</div>
      <small>{t.scope.join(', ')}{t.after.length ? ' · 선행 ' + t.after.map(n => '#' + n).join(', ') : ''}</small>
    </li>)}</ol>
    <details><summary>계획 원문</summary><pre>{text}</pre></details>
  </div>
}

type BoardProps = {
  root: Job; jobs: Job[]; views: Record<string, SessionView>; open: (job: Job) => void; rail?: boolean
}

// 기록은 실행 순서대로 쌓인다. 재수정이나 한도 초과로 다시 맡긴 작업은 마지막 담당자를 표시한다.
export function LeadBoard({ root, jobs, views, open, rail }: BoardProps) {
  const team = root.team
  if (!team?.board) return null
  const { tasks, notice, parallel } = team.board
  const steps = jobs.filter(j => j.group === root.id && j.step)
  const latest = new Map(steps.filter(j => j.step?.taskId).map(j => [j.step!.taskId!, j]))
  const completed = tasks.filter(t => latest.get(t.id)?.status === 'done').length
  const finished = ended(root.status)
  const stage = team.outcome ? OUTCOMES[team.outcome] : finished ? STATUSES[root.status] :
    team.stage === 'review' ? '검토와 테스트' : STAGES[team.stage]
  const row = (key: string, label: string, job?: Job, detail?: string, queued?: string) => {
    const view = job?.key ? views[job.key] : undefined
    const verdict = job?.step?.verdict
    const status = job ? (verdict === 'pass' ? '통과' : verdict === 'fix' ? '수정 요청' : verdict === 'blocked' ? '확인 필요' :
      job.status === 'waiting' ? '승인·답변 필요' : STATUSES[job.status]) : finished ? '미실행' : queued || '대기'
    const activity = job && !ended(job.status) && (view?.streamingText?.slice(-120).trim() || job.updates.at(-1)?.text)
    return <button key={key} type="button" className="lead-task" disabled={!job || (rail && !view)} onClick={() => job && open(job)}>
      <span><strong>{label}</strong><span className={'desk-status is-' + (verdict && verdict !== 'pass' ? 'waiting' : job?.status ?? 'queued')}>{status}</span></span>
      {job && <small>{job.step?.fallback && '대체 실행 · '}{job.roleName} · {job.agent}{(job.usedModel || job.model) && ' · ' + (job.usedModel || job.model)}</small>}
      {detail && <small title={detail}>{detail}</small>}
      {activity && <small className="lead-activity">{activity}</small>}
    </button>
  }
  const check = steps.find(j => j.step?.stage === 'check')
  return <section className={'lead-board' + (rail ? ' lead-rail' : '')} aria-label="리드와 팀 작업판">
    <div className="desk-line"><strong><Glyph name="users" size={14} /> 리드 + 팀</strong><span role="status">{stage}</span></div>
    <small>{root.agent}{root.model && ' · ' + root.model} · 동시 구현 최대 {parallel}명</small>
    {notice && <p className="notice">{notice}</p>}
    {!tasks.length && <p>{finished ? '배정된 작업이 없습니다.' : '리드가 작업 범위와 순서를 정하고 있습니다.'}</p>}
    {check && row('check', '계획 검토', check)}
    {!!tasks.length && <>
      <div className="lead-progress"><progress max={tasks.length} value={completed} aria-label="구현 완료" />{completed} / {tasks.length} 구현</div>
      {tasks.map(t => {
        const wait = t.after.filter(n => latest.get(n)?.status !== 'done')
        const task = latest.get(t.id)
        return row(String(t.id), '#' + t.id + ' ' + t.title, task,
          (task ? '' : WORKERS[t.kind] + ' · ') + t.scope.join(', ') + (t.after.length ? ' · 선행 ' + t.after.map(n => '#' + n).join(', ') : ''),
          wait.length ? '선행 작업 대기' : undefined)
      })}
      <div className="desk-line"><strong>독립 검증</strong><small>재수정 {team.round} / {team.limit}회</small></div>
      {(['review', 'test'] as const).map(s => row(s, STAGES[s], steps.findLast(j => j.step?.stage === s && j.step.round === team.round)))}
    </>}
    {rail && !!steps.some(j => j.key && views[j.key] && j.key !== root.key) && <small>작업을 누르면 옆에서 대화와 승인 요청을 확인할 수 있습니다.</small>}
  </section>
}
