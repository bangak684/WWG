import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ended, outcomeLabel, prerequisites, stageLabel, STATUSES, teamReceipt, WORKERS, writePaths, type Assignment, type Job, type TeamBoard, type TeamReceipt } from '../../shared/desk'
import type { AgentChoice, SessionView, SubagentRun, Todo } from '../../shared/types'
import { meterFor, teamOutput } from '../../shared/team-activity'
import { modelLabel } from '../../shared/models'
import { tokenNumber } from '../../shared/turn-tokens'
import { Glyph } from './Mark'
import { RequestCard } from './RequestCard'
import { elapsed, errorText } from './chatLogic'
import { rateLabel } from './TurnMeter'
import { agentName } from './workspace'

// 리드가 반환한 JSON은 해당 대화의 작업 기록과 일치할 때만 목록으로 표시한다.
export const LeadPlans = createContext<ReadonlyMap<string, TeamBoard>>(new Map())
const scopeText = (paths: string[]) => paths.map(s => s === '.' ? '프로젝트 전체' : s).join(', ')
const scopeCheck = (j: Job, board: TeamBoard) => !board.inspect && j.step?.stage === 'inspect'
const taskDetail = (t: Assignment) => {
  const required = prerequisites(t)
  const ids = (list: number[]) => list.map(n => '#' + n).join(', ')
  return scopeText(writePaths(t)) + (required.length ? ' · 선행 ' + ids(required) : '') +
    (t.conflicts?.length ? ' · 수정 범위 겹침 ' + ids(t.conflicts) : '')
}
// 범위 확인이 끝나도 실제 구현을 마치기 전까지는 완료로 세지 않는다.
function assignments(steps: Job[], board: TeamBoard) {
  return new Map(steps.filter(j => j.step?.taskId && !(scopeCheck(j,board) && j.status === 'done')).map(j => [j.step!.taskId!, j]))
}
const roundText = (stage: string, round: number) => (stage === 'fix' ? '재수정 ' : '재검증 ') + round + '회'
type Leader = Pick<SessionView,'key' | 'sessionId' | 'agent' | 'workspace' | 'dir' | 'worktree'>
type Source = Pick<Job,'key' | 'sessionId' | 'agent' | 'dir' | 'worktree'>

// CLI나 프로젝트가 다른데 세션 번호만 같은 기록을 열지 않는다. 새 세션은 아직 번호가 없을 수 있다.
export function sameLeader(leader: Leader, row: Source) {
  if (leader.agent !== row.agent || (leader.workspace ?? leader.dir) !== row.dir || !!leader.worktree !== row.worktree) return false
  return leader.sessionId && row.sessionId ? leader.sessionId === row.sessionId : leader.key === row.key
}

// 완료 직후에도 같은 배정의 담당자와 요약을 유지한다. 다음 요청은 teamResult를 초기화한다.
function currentTeam(leader: SessionView, jobs: Job[]) {
  if (leader.teamId) return jobs.find(j => j.id === leader.teamId && j.team && sameLeader(leader,j))
  if (!leader.teamResult) return
  const trigger = leader.entries.findLast(e => 'decisionId' in e && e.decisionId)
  if (!trigger || !('decisionId' in trigger) || !trigger.decisionId) return
  return jobs.find(j => j.team?.decisionId === trigger.decisionId && sameLeader(leader,j))
}

// 리드가 담당자들을 기다리는 동안 실제 CLI는 idle이다. 요약에는 이번에 맡긴 목표와
// 독립 검증까지 포함한 진행을 보여 주고, 대화의 원래 요약과 실행 상태는 건드리지 않는다.
export function teamRail(leader: SessionView | null, jobs?: Job[]): SessionView | null {
  if (!leader || leader.subagent || !jobs) return leader
  const root = currentTeam(leader,jobs)
  if (!root?.team?.decisionId) return leader
  const team = root?.team
  const board = team?.board
  if (!root || !team || !board?.tasks.length) return leader
  const steps = jobs.filter(j => j.group === root.id && j.step)
  const final = ended(root.status)
  const todo = (label: string, job?: Job): Todo => {
    const verdict = job?.step?.verdict
    const complete = job?.status === 'done' && (!verdict || verdict === 'pass')
    const working = !!job && !ended(job.status)
    const detail = job?.status === 'waiting' ? '승인·답변 필요' :
      verdict === 'fix' ? board.inspect ? '근거 확인 필요' : '수정 요청' :
      verdict === 'blocked' ? '판정 확인 필요' :
      job && !complete && !working ? STATUSES[job.status] : !job && final ? '미실행' : ''
    return { content:detail ? label + ' · ' + detail : label, status:complete ? 'completed' : working ? 'in_progress' : 'pending' }
  }
  const latest = assignments(steps,board)
  const todos = board.tasks.map(t => todo(t.title, latest.get(t.id)))
  for (const stage of board.inspect ? ['review'] as const : ['review','test'] as const) {
    const check = steps.findLast(s => s.step?.stage === stage && s.step.round === team.round)
    todos.push(todo(stageLabel(stage,board),check))
  }
  return {
    ...leader, state:final ? leader.state : root.status === 'waiting' ? 'requires_action' : 'running',
    summary:{ goal:root.prompt, todos, todoDone:todos.filter(t => t.status === 'completed').length, todoTotal:todos.length },
  }
}

export function plansFor(jobs: Job[], leader: Leader | null) {
  const boards = new Map<string, TeamBoard>()
  const byGroup = new Map<string, TeamBoard>()
  for (const job of jobs) {
    if (job.team?.board?.tasks.length && !job.team.board.notice &&
      leader && sameLeader(leader,job)) byGroup.set(job.id, job.team.board)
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
      <small>{taskDetail(t)}</small>
    </li>)}</ol>
    <details><summary>계획 원문</summary><pre>{text}</pre></details>
  </div>
}

type BoardProps = {
  root: Job; jobs: Job[]; agents?: AgentChoice[]; views: Record<string, SessionView>; open: (job: Job) => void; rail?: boolean; inline?: boolean
}

type Activity = Pick<BoardProps, 'root' | 'jobs'>
type Live = Pick<BoardProps, 'views' | 'open' | 'agents'> & { inspecting?: string }
const Decisions = createContext<ReadonlyMap<string, Activity>>(new Map())
const LiveJobs = createContext<Live | null>(null)
const Earlier = createContext<ReadonlyMap<string,TeamReceipt>>(new Map())

// 협업용 세션은 역할 지시만 전달하고 부모 대화 전문은 추가로 보내지 않는다.
// 오른쪽 요약에서는 같은 대화에 연결하되 재수정에 재사용한 세션은 한 줄로 갱신한다.
export function teamMembers(leader: SessionView | null, jobs: Job[] = [], views: Live['views']): SubagentRun[] {
  const prior = leader?.subagents ?? []
  if (!leader || leader.subagent) return prior
  const root = currentTeam(leader,jobs)
  if (!root) return prior
  const members = new Map<string, SubagentRun>()
  for (const j of jobs) {
    if (j.group !== root.id || !j.step || !j.role || !j.key || !views[j.key]) continue
    const v = views[j.key]
    if (j.sessionId && v.sessionId && j.sessionId !== v.sessionId) continue
    const task = root.team?.board?.tasks.find(t => t.id === j.step?.taskId)
    const done = ended(j.status)
    const title = [j.roleName || stageLabel(j.step.stage, root.team?.board), task?.title,
      root.team?.board && scopeCheck(j,root.team.board) && '수정 범위 확인',
      j.step.round ? roundText(j.step.stage,j.step.round) : ''].filter(Boolean).join(' · ')
    members.set(j.key, {
      key: j.key, sessionId: v.sessionId, agent: j.agent, title, startedAt: j.created,
      state: done ? (j.status === 'done' ? 'idle' : 'error') : j.status === 'waiting' || v.pending.length ? 'requires_action' : 'running',
      ...(done && { endedAt: j.updated }),
    })
  }
  return [...members.values(), ...prior.filter(r => !members.has(r.key))]
}

// 같은 문장으로 여러 번 요청하더라도 해당 차례의 작업만 연결한다.
export function TeamActivities({ jobs, earlier, leader, views, agents, open, inspecting, children }: Live & {
  jobs?: Job[]; earlier?: TeamReceipt[]; leader: Leader; children: ReactNode
}) {
  const decisions = useMemo(() => {
    const result = new Map<string, Activity>()
    if (!jobs) return result
    const roots = new Map<string, Activity>()
    for (const job of jobs) {
      if (!job.team?.decisionId || !job.team.board || !sameLeader(leader,job)) continue
      const activity = { root: job, jobs: [] as Job[] }
      roots.set(job.id, activity)
      result.set(job.team.decisionId, activity)
    }
    for (const job of jobs) if (job.step) roots.get(job.group)?.jobs.push(job)
    return result
  }, [jobs, leader.key, leader.sessionId,leader.agent,leader.dir,leader.workspace,leader.worktree])
  const archive = useMemo(() => {
    const result = new Map<string,TeamReceipt>()
    for (const r of earlier ?? []) {
      if (sameLeader(leader,r)) result.set(r.decisionId,r)
    }
    return result
  }, [earlier,leader.key,leader.sessionId,leader.agent,leader.dir,leader.workspace,leader.worktree])
  return <Decisions.Provider value={decisions}><Earlier.Provider value={archive}>
    <LiveJobs.Provider value={{ views, open, agents, inspecting }}>{children}</LiveJobs.Provider>
  </Earlier.Provider></Decisions.Provider>
}

// 검토자의 제어 행만 읽기 좋은 결과로 표시한다. 원본과 일반 담당자의 본문은 그대로 둔다.
export function memberResult(job: Job) {
  if (job.error || !job.step?.verdict) return job.error || job.answer
  const verdict = job.step.verdict
  const report = job.answer.trimEnd().replace(/(?:^|\r?\n)WWG_VERDICT: (PASS|BLOCKED|FIX)$/, '')
  if (report === job.answer.trimEnd()) return job.answer
  const label = verdict === 'pass' ? '통과' : verdict === 'fix' ? '수정 요청' : '확인 필요'
  const body = report.replace(/(?:^|\r?\n)WWG_FIX:[ \t]*(\d+(?:[ \t]*,[ \t]*\d+)*)[ \t]*$/, (_, ids:string) =>
    '\n수정 요청 대상 · ' + ids.split(',').map(n => '#' + n.trim()).join(', ')).trim()
  return body || label
}

function memberTitle(job: Job, board: TeamBoard | undefined, agents: AgentChoice[] = []) {
  const step = job.step
  const task = step?.taskId && board?.tasks.find(t => t.id === step.taskId)
  const stage = step && stageLabel(step.stage,board)
  return [
    task && '#' + task.id + ' ' + task.title,
    board && scopeCheck(job,board) && stage,
    job.roleName,
    !task && stage !== job.roleName && stage,
    step?.round && roundText(step.stage,step.round),
    step?.fallback && '대체 실행', agentName(job.agent,agents),
  ].filter(Boolean).join(' · ')
}

function InlineBoard({ activity }: { activity: Activity }) {
  const live = useContext(LiveJobs)
  if (!live) return null
  return <>
    <LeadBoard {...activity} {...live} inline />
    <details className="lead-assignments">
      <summary>역할별 요청과 담당 범위</summary>
      {activity.root.team?.board?.tasks.map(t => <div key={t.id}>
        <strong>#{t.id} {t.title}</strong><p>{t.task}</p><small>{taskDetail(t)}</small>
      </div>)}
    </details>
    {ended(activity.root.status) && <details className="lead-assignments">
      <summary>담당자별 결과</summary>
      {activity.jobs.filter(j => j.role && (j.answer || j.error)).map(j => <div key={j.id}>
        <strong>{memberTitle(j,activity.root.team?.board,live.agents)}</strong>
        <p>{memberResult(j)}</p>
      </div>)}
    </details>}
  </>
}

function LiveApprovals({ activity }: { activity: Activity }) {
  const live = useContext(LiveJobs)
  if (!live) return null
  return <>{activity.jobs.map(j => {
    const child = j.key && j.key !== activity.root.key && live.views[j.key]
    if (!child || ended(j.status) || !child.pending?.length || child.teamId !== activity.root.id) return null
    return <section key={j.id} className="lead-requests" hidden={live.inspecting === child.key}>
      <strong>{memberTitle(j,activity.root.team?.board,live.agents)}</strong>
      {child.pending.map(p => <RequestCard key={p.id} request={p} sessionKey={child.key} />)}
    </section>
  })}</>
}

function HistoryBoard({ receipt }: { receipt: TeamReceipt }) {
  const [loaded,setLoaded] = useState<Activity>()
  const [error,setError] = useState('')
  useEffect(() => {
    let current = true
    void window.wwg.teamHistory(receipt.id).then(rows => {
      if (!current) return
      const root = rows.find(j => j.id === receipt.id && j.team?.decisionId === receipt.decisionId && j.team?.board &&
        j.agent === receipt.agent && j.dir === receipt.dir && j.worktree === receipt.worktree && j.sessionId === receipt.sessionId)
      if (!root) throw new Error('이 협업 기록을 열 수 없습니다.')
      setLoaded({ root,jobs:rows.filter(j => j.step && j.group === root.id) })
    }).catch(err => { if (current) setError(errorText(err)) })
    return () => { current = false }
  }, [receipt.id,receipt.decisionId,receipt.agent,receipt.dir,receipt.worktree,receipt.sessionId])
  if (!loaded) return <p className="notice" role="status">{error || '협업 기록을 여는 중입니다.'}</p>
  return <><InlineBoard activity={loaded} />{loaded.root.error && <div className="notice">{loaded.root.error}</div>}</>
}

export function TeamReply({ id, fallback }: { id: string; fallback: string }) {
  const activity = useContext(Decisions).get(id)
  const earlier = useContext(Earlier).get(id)
  const [expanded, setExpanded] = useState(false)
  if (activity && !ended(activity.root.status)) return <div className="lead-inline">
    <InlineBoard activity={activity} /><LiveApprovals activity={activity} />
  </div>
  const row = activity ? teamReceipt(activity.root) : earlier
  const output = activity ? teamOutput(activity.jobs) : earlier?.output
  if (!row) return <p className="team-proposal">{fallback}</p>
  return <div className="lead-inline">
    <button className="lead-recap" type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <Glyph name="users" size={14} /><strong>팀 작업 {row.count}개</strong>
      <span className={'desk-status is-' + row.status}>{row.summary}</span>
      <small title={output ? outputHelp : undefined}>{output && <><span className="lead-total">{output}</span> · </>}{stepTime(row.updated - row.created)}</small><Glyph name="chevronRight" size={13} />
    </button>
    {expanded && (activity ? <InlineBoard activity={activity} /> : <HistoryBoard key={row.id} receipt={row} />)}
    {activity?.root.error && activity.root.error !== row.summary && <div className="notice">{activity.root.error}</div>}
  </div>
}

const outputHelp = '재수정과 독립 검증을 포함해 각 담당자가 보낸 출력 토큰의 합계입니다. 리드의 출력은 제외합니다.'
const stepTime = (ms: number) => ms < 1000 ? '1초 미만' : elapsed(ms)
export function TeamOutput({ id, queued }: { id: string; queued: number }) {
  const activity = [...useContext(Decisions).values()].find(a => a.root.id === id)
  const live = useContext(LiveJobs)
  if (!activity || !live) return null
  const running = activity.jobs.filter(j => !ended(j.status))
  const waiting = running.filter(j => j.status === 'waiting').length
  return <div className="team-output">
    <strong>{waiting ? '승인·답변 필요 ' + waiting + '건' : running.length ? '팀 작업 ' + running.length + '건 진행 중' : '다음 단계 준비 중'}</strong>
    <span>{teamOutput(activity.jobs, live.views)}</span>
    {queued > 0 && <span>다음 메시지 {queued}건 대기</span>}
  </div>
}

function StepMeter({ job, view }: { job: Job; view?: SessionView }) {
  const done = ended(job.status)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (done) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [done])
  const meter = meterFor(job, view)
  const info = [
    Number.isFinite(job.created) && stepTime((done ? job.updated : now) - job.created),
    meter?.output != null && (!meter.estimated || meter.output > 0) && ('출력 ' + (meter.estimated ? '약 ' : meter.interim ? '중간 ' : '') + tokenNumber(meter.output) + ' 토큰'),
    meter?.rate && ((meter.average ? meter.request ? '요청 평균 ' : '평균 ' : '') + (meter.estimated ? '약 ' : '') + rateLabel(meter.rate)),
  ].filter(Boolean).join(' · ')
  return info ? <small className="step-meter">{info}</small> : null
}

// 기록은 실행 순서대로 쌓인다. 재수정이나 한도 초과로 다시 맡긴 작업은 마지막 담당자를 표시한다.
export function LeadBoard({ root, jobs, views, agents = [], open, rail, inline }: BoardProps) {
  const team = root.team
  if (!team?.board) return null
  const board = team.board
  const { tasks, notice, parallel, inspect } = board
  const action = inspect ? '조사' : '구현'
  const checks = inspect ? ['review'] as const : ['review', 'test'] as const
  const steps = jobs.filter(j => j.group === root.id && j.step)
  const latest = assignments(steps,board)
  const active = [...latest.values()].filter(j => !ended(j.status))
  const running = active.filter(j => j.status === 'running' && !scopeCheck(j,board)).length
  const completed = tasks.filter(t => latest.get(t.id)?.status === 'done').length
  const finished = ended(root.status)
  const stage = team.outcome ? outcomeLabel(team.outcome, team.board, team.level) : finished ? STATUSES[root.status] :
    team.stage === 'review' && !inspect ? '검토와 테스트' : stageLabel(team.stage, team.board)
  const row = (key: string, label: string, job?: Job, detail?: string, queued?: string) => {
    const view = job?.key ? views[job.key] : undefined
    const verdict = job?.step?.verdict
    const status = job ? (verdict === 'pass' ? '통과' : verdict === 'fix' ? inspect ? '근거 확인 필요' : '수정 요청' : verdict === 'blocked' ? '확인 필요' :
      scopeCheck(job,board) && job.status === 'running' ? '수정 범위 확인 중' :
      job.status === 'waiting' ? '승인·답변 필요' : STATUSES[job.status]) : finished ? '미실행' : queued || '대기'
    const activity = job && !ended(job.status) && (view?.streamingText?.slice(-120).trim() || job.updates.at(-1)?.text)
    return <button key={key} type="button" className="lead-task" disabled={!job || (rail && !view) || (inline && !view && !job.sessionId)} onClick={() => job && open(job)}>
      <span><strong>{label}</strong><span className={'desk-status is-' + (verdict && verdict !== 'pass' ? 'waiting' : job?.status ?? 'queued')}>{status}</span></span>
      {job && <small>{job.step?.fallback && '대체 실행 · '}{job.roleName} · {agentName(job.agent,agents)}{(job.usedModel || job.model) && ' · ' + modelLabel(job.usedModel || job.model)}</small>}
      {detail && <small title={detail}>{detail}</small>}
      {job && <StepMeter job={job} view={view} />}
      {activity && <small className="lead-activity">{activity}</small>}
      {job?.error && <small className="lead-issue" title={job.error}>{job.error}</small>}
    </button>
  }
  const check = steps.find(j => j.step?.stage === 'check')
  const recap = inline && finished
  const total = finished && !recap && teamOutput(steps,views)
  return <section className={'lead-board' + (rail ? ' lead-rail' : '')} aria-label={inline ? '대화에서 팀 진행 상황' : '리드와 팀 작업판'}>
    {!recap && <div className="desk-line"><strong><Glyph name="users" size={14} /> {inline ? '리드가 나눈 작업 ' + tasks.length + '개' : '리드 + 팀'}</strong><span role="status">{stage}</span></div>}
    <small>{agentName(root.agent,agents)}{root.model && ' · ' + modelLabel(root.model)} · 동시 {action} 최대 {parallel}명{inspect && ' · 조사 전용'}
      {!finished && running > 0 && <strong> · {running}명 {running > 1 ? '동시 실행 중' : '실행 중'}</strong>}</small>
    {notice && <p className="notice">{notice}</p>}
    {!tasks.length && <p>{finished ? '배정된 작업이 없습니다.' : '리드가 작업 범위와 순서를 정하고 있습니다.'}</p>}
    {check && row('check', '계획 검토', check)}
    {!!tasks.length && <>
      <div className="lead-progress"><progress max={tasks.length} value={completed} aria-label={action + ' 완료'} />{completed} / {tasks.length} {action}</div>
      <div className="lead-members">{tasks.map(t => {
        const wait = t.after.filter(n => latest.get(n)?.status !== 'done')
        const task = latest.get(t.id)
        const queued = wait.some(n => !t.conflicts?.includes(n)) ? '선행 작업 대기' : wait.length ? '수정 범위 겹침' :
          active.length >= parallel ? '자리 대기' : undefined
        return row(String(t.id), '#' + t.id + ' ' + t.title, task, (task ? '' : WORKERS[t.kind] + ' · ') + taskDetail(t), queued)
      })}</div>
      <div className="desk-line"><strong>독립 검증</strong>{!inspect && <small>재수정 {team.round} / {team.limit}회</small>}</div>
      <div className="lead-members">{checks.map(s => row(s, stageLabel(s, team.board), steps.findLast(j => j.step?.stage === s && j.step.round === team.round)))}</div>
    </>}
    {total && <small className="lead-total" title={outputHelp}>{total}</small>}
    {rail && !!steps.some(j => j.key && views[j.key] && j.key !== root.key) && <small>작업을 누르면 옆에서 대화와 승인 요청을 확인할 수 있습니다.</small>}
  </section>
}
