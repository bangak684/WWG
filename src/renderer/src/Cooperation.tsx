import { useEffect, useState } from 'react'
import { MAX_ASSIGNMENTS, MAX_WORKERS, MAX_JOBS, outcomeLabel, stageLabel, STATUSES, TEAM_LEVELS, TEAM_LEVEL_ORDER, ended, teamLimit, teamRequestCount, type DeskAction, type DeskSnapshot, type Job, type Role, type TeamLevel, type TeamPlan, type TeamSlot } from '../../shared/desk'
import { type AgentChoice, type ModelChoice, type SessionView } from '../../shared/types'
import { errorText } from './chatLogic'
import { modelOptions } from './models'
import { useStored } from './stored'
import { leadRequest, mayDelegate, routeLabels, routeRole, validRoute, type RouteSlot } from '../../shared/team-settings'
import { inspectionOnly } from '../../shared/team-intent'
import { useTeamPreferences } from './TeamPreferences'
import { agentName, folderName } from './workspace'
import { useTeamDraft } from './Chat'
import { Glyph } from './Mark'
import { RequestCard } from './RequestCard'
import { LeadBoard } from './LeadBoard'
import { TurnMeter } from './TurnMeter'

const slots = [['build', '구현'], ['review', '코드 검토'], ['test', '테스트']] as const
const defaults = { build: 'build', review: 'review', test: 'qa', limit: 1 }

// AI가 제안한 역할 하나를 고치고, 그 CLI의 모델과 추론 강도를 고른다
function PlanRoleEditor({ label, role, agents, disabled, onChange, modelOnly }: {
  modelOnly?: boolean; label: string; role: Role; agents: AgentChoice[]; disabled: boolean; onChange: (role: Role) => void
}) {
  const [models, setModels] = useState<ModelChoice[] | 'loading' | 'error'>('loading')
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let live = true
    setModels('loading')
    window.wwg.cliModels(role.agent, false).then(
      (list) => { if (live) setModels(modelOptions(list)) },
      () => { if (live) setModels('error') },
    )
    return () => { live = false }
  }, [role.agent, reload])
  const list = Array.isArray(models) ? models : []
  const current = list.find((m) => m.value === role.model) ?? null
  const efforts = current?.effortChoices ?? []
  const changeAgent = (agent: string) => onChange({ ...role, agent, model: '', effort: '' })
  const changeModel = (model: string) => {
    const next = list.find((m) => m.value === model)
    const effort = next?.effortChoices?.some((c) => c.value === role.effort) ? role.effort : ''
    onChange({ ...role, model, effort })
  }
  return (
    <article className="team-plan-role">
      {!modelOnly && <header>
        <span className="team-plan-slot">{label}</span>
        <input aria-label={label + ' 역할 이름'} value={role.name} maxLength={48} disabled={disabled} onChange={(e) => onChange({ ...role, name: e.target.value })} />
      </header>}
      <div className="team-plan-fields">
        <label className="desk-field">CLI
          <select aria-label={label + ' CLI'} value={role.agent} disabled={disabled} onChange={(e) => changeAgent(e.target.value)}>
            {!agents.some((a) => a.id === role.agent) && <option value={role.agent} disabled>{role.agent}</option>}
            {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
        <label className="desk-field">모델
          <select aria-label={label + ' 모델'} value={role.model} disabled={disabled || !Array.isArray(models)} onChange={(e) => changeModel(e.target.value)}>
            <option value="">기본값</option>
            {!list.some((m) => m.value === role.model) && role.model && <option value={role.model}>{role.model}</option>}
            {list.map((m) => <option key={m.value} value={m.value}>{m.displayName}</option>)}
          </select>
        </label>
        {efforts.length > 0 && (
          <label className="desk-field">추론 강도
            <select aria-label={label + ' 추론 강도'} value={role.effort} disabled={disabled} onChange={(e) => onChange({ ...role, effort: e.target.value })}>
              <option value="">기본</option>
              {efforts.map((c) => <option key={c.value} value={c.value}>{c.displayName}</option>)}
            </select>
          </label>
        )}
      </div>
      {models === 'error' && <small role="alert">모델 목록을 읽지 못했습니다. <button type="button" className="quiet" onClick={() => setReload((n) => n + 1)}>다시 읽기</button></small>}
      {models === 'loading' && <small role="status">모델 목록을 읽는 중…</small>}
      {!modelOnly && <details className="team-plan-instructions">
        <summary>역할 지침 보기·수정</summary>
        <textarea aria-label={label + ' 역할 지침'} value={role.instructions} maxLength={4000} disabled={disabled} onChange={(e) => onChange({ ...role, instructions: e.target.value })} />
      </details>}
    </article>
  )
}

type TeamSetupProps = {
  view: SessionView; data?: DeskSnapshot; agents: AgentChoice[]; roles: () => void; busy: boolean
  start: (input: Extract<DeskAction, {type: 'team'}>) => Promise<boolean>
}

export function TeamSetup(props: TeamSetupProps) {
  const [mode, setMode] = useStored('wwg.teamWorkflow', 'lead')
  return <>
    <div className="team-level-buttons team-workflow" role="group" aria-label="협업 방식">
      {([['lead', '팀 구성'], ['legacy', '단계별 실행']] as const).map(([id, label]) =>
        <button key={id} className={'team-level-btn' + (mode === id ? ' is-on' : '')}
          aria-pressed={mode === id} disabled={props.busy} onClick={() => setMode(id)}>{label}</button>)}
    </div>
    {mode === 'legacy' ? <LegacyTeamSetup {...props} /> : <LeadSetup {...props} />}
  </>
}

function LeadSetup({ view, data, agents, busy, start }: TeamSetupProps) {
  const { text, edit, attached, clear, locked } = useTeamDraft(view.key)
  const { settings, recovered, automatic, setAutomatic, setParallel, setLimit, setAdvisor, setBackup, save } = useTeamPreferences()
  const { parallel, limit, advisor, backup, overrides } = settings
  const [manual, setManual] = useState(false)
  const [editing, selectEditor] = useState<RouteSlot | null>(null)
  // 이름·지침을 모두 선택하고 지우는 중에는 마지막으로 저장한 역할을 일반 대화에 사용한다.
  const [unfinished, setUnfinished] = useState<Role | null>(null)
  const setEditing = (key: RouteSlot | null) => { setUnfinished(null); selectEditor(key) }
  const changeRole = (key: RouteSlot, role: Role) => {
    if (!validRoute(role)) { setUnfinished(role); return }
    setUnfinished(null)
    save(old => ({ ...old,[key]:role }))
  }
  const [sending, setSending] = useState(false)
  const enabled = (id: string) => agents.some(a => a.id === id)
  const resolve = (slot: RouteSlot) => routeRole(view, overrides, slot)
  const keys = (Object.keys(routeLabels) as RouteSlot[]).filter(k => (k !== 'advisor' || advisor) && (k !== 'fallback' || backup))
  const invalid = keys.find(k => {
    const r = resolve(k)
    return !enabled(r.agent) || !r.name.trim() || !r.instructions.trim()
  })
  const { agent, model } = resolve('fallback')
  const builders = (['build', 'front', 'heavy', 'writer'] as const).map(resolve)
  const duplicate = backup && builders.every(r => r.agent === agent && r.model === model)
  const seats = Math.max(2, parallel)
  const problem = !data ? '역할을 불러오고 있습니다.' :
    data.active + seats > MAX_JOBS ? '협업에 필요한 ' + seats + '자리가 비면 시작할 수 있습니다.' :
    view.state === 'requires_action' || view.state === 'running' || view.teamId ? '진행 중인 작업이 끝나면 시작할 수 있습니다.' :
    !mayDelegate(view) ? '계획·읽기 전용 모드에서는 리드가 직접 응답합니다.' :
    attached ? '첨부를 빼고 프로젝트 안의 파일 경로를 적어 주세요.' :
    text.length > 16000 ? '목표를 16,000자 이내로 줄여 주세요.' :
    unfinished && editing && keys.includes(editing) ? '빈 이름과 지침은 저장되지 않습니다. 일반 대화에는 이전 설정을 사용합니다.' :
    invalid ? routeLabels[invalid] + '의 CLI, 이름과 지침을 확인하세요.' :
    duplicate ? '대체할 CLI 또는 모델을 워커와 다르게 선택하세요.' : ''
  const disabled = busy || sending || locked
  const blocked = disabled || !text.trim() || !!problem
  const launch = async () => {
    if (blocked) return
    setSending(true)
    try {
      if (await start({ type: 'team', ...leadRequest(view, text, settings) })) clear()
    } finally { setSending(false) }
  }
  const extra = advisor ? 1 : 0
  const inspect = inspectionOnly(text)
  const minimum = (inspect ? 4 : 5) + extra
  const workers = MAX_ASSIGNMENTS * (backup ? 2 : 1)
  const max = 2 + extra + (inspect ? workers + 1 : (workers + 2) * (1 + limit) + (parallel > 1 ? workers : 0))
  return <>
    <div className="desk-pane team-setup">
      <div className="desk-line">
        <h3>리드 · {agentName(view.agent, agents)}{view.model && ' · ' + view.model}</h3>
        <span className="team-folder" title={view.dir}><Glyph name="folder" size={13} />{folderName(view.dir)}{view.worktree && ' · ' + view.worktree.branch}</span>
      </div>
      <label className="team-ai-toggle"><input type="checkbox" checked={automatic} disabled={disabled} onChange={e => setAutomatic(e.target.checked)} />일반 대화에서 AI가 필요할 때 팀 구성</label>
      {recovered && <p className="notice" role="status">저장된 설정 중 읽을 수 없는 항목에 기본값을 적용했습니다.</p>}
      <p className="team-brief">리드가 직접 처리하거나 최대 {MAX_ASSIGNMENTS}개 작업을 나눕니다. 독립 작업은 동시에 시작합니다. 수정할 파일이 불분명하면 담당자별로 한 번씩 더 확인할 수 있습니다. 수정 범위가 겹치거나 앞 결과가 필요하면 순서대로 진행합니다.</p>
      <p className="team-brief">기본값은 현재 대화의 CLI와 모델입니다. 다른 CLI를 지정하면 해당 역할에 요청과 작업 맥락이 전달됩니다. 이미지를 첨부하거나 계획·읽기 전용 모드를 사용하면 리드가 직접 답합니다.</p>
      <div className="team-roles">
        <label className="desk-field">동시 작업
          <select value={parallel} disabled={disabled} onChange={e => setParallel(Number(e.target.value))}>
            {Array.from({ length: MAX_WORKERS }, (_, i) => <option key={i} value={i + 1}>{i ? '워커 최대 ' + (i + 1) + '명' : '1명씩 순서대로'}</option>)}
          </select>
        </label>
        <label className="desk-field">자동 재수정
          <select value={limit} disabled={disabled} onChange={e => setLimit(Number(e.target.value))}>
            {[0, 1, 2].map(n => <option key={n} value={n}>{n ? '최대 ' + n + '회' : '하지 않음'}</option>)}
          </select>
        </label>
      </div>
      <label className="team-ai-toggle"><input type="checkbox" checked={advisor} disabled={disabled} onChange={e => setAdvisor(e.target.checked)} />어드바이저가 구현 전 계획 검토</label>
      <label className="team-ai-toggle"><input type="checkbox" checked={backup} disabled={disabled} onChange={e => {
        setBackup(e.target.checked)
        if (e.target.checked) setEditing('fallback')
      }} />워커 사용 한도 초과 시 다른 CLI·모델로 한 번 재시도</label>
      <div className="desk-line"><strong>역할별 CLI와 모델</strong><small>이 Mac에 설정 저장</small></div>
      <div className="team-routes">
        {keys.map(key => {
          const role = resolve(key)
          return <div key={key}>
            <button className="team-route" aria-expanded={editing === key} onClick={() => setEditing(editing === key ? null : key)}>
              <span>{routeLabels[key]}</span>
              <small>{agentName(role.agent, agents)} · {role.model || '기본 모델'}{role.effort && ' · ' + role.effort}</small>
              <Glyph name="chevronRight" size={12} />
            </button>
            {editing === key && <>
              <PlanRoleEditor label={routeLabels[key]} modelOnly={key === 'fallback'} role={unfinished ?? role} agents={agents} disabled={disabled}
                onChange={r => changeRole(key,r)} />
              {unfinished && <small className="notice" role="alert">이름과 지침을 채우면 저장합니다. 이대로 닫으면 이전 값이 유지됩니다.</small>}
              {overrides[key] && <button className="quiet" disabled={disabled} onClick={() => {
                setUnfinished(null)
                save(old => {
                  const next = { ...old }
                  delete next[key]
                  return next
                })
              }}>이 역할 기본값 복원</button>}
            </>}
          </div>
        })}
      </div>
      <button className="quiet team-manual" aria-expanded={manual} onClick={() => setManual(!manual)}>
        <Glyph name="chevronRight" size={12} />이번 요청은 팀으로 바로 실행</button>
      {manual && <label className="desk-field">함께 해결할 일
        <textarea aria-label="협업 목표" autoFocus maxLength={16000} disabled={disabled} value={text}
          placeholder="원하는 결과와 확인할 조건을 적으세요." onChange={e => edit(e.target.value)} />
      </label>}
    </div>
    <footer>
      <small role="status">{problem || (inspect ? '조사 전용' : '구현과 검증') + '으로 팀을 실행하면 ' + minimum + '–' + max + '회 요청 예상 · 각 계정의 사용량이 차감될 수 있습니다.'}</small>
      {manual && <button className="button button-primary" disabled={blocked} onClick={() => void launch()}><Glyph name="play" size={12} />팀으로 실행</button>}
    </footer>
  </>
}

function LegacyTeamSetup({ view, data, agents, roles, busy, start }: TeamSetupProps) {
  const [setup, choose] = useStored('wwg.teamSetup', defaults)
  const [aiMode, setAiMode] = useStored('wwg.teamAi', false)
  const [level, setLevel] = useStored<TeamLevel>('wwg.teamLevel', 'standard')
  const [plan, setPlan] = useState<TeamPlan | null>(null)
  const [planGoal, setPlanGoal] = useState('')
  const [planning, setPlanning] = useState(false)
  const [planError, setPlanError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const { text, edit, attached, clear, locked } = useTeamDraft(view.key)
  const usable = agents
  const levelSpec = TEAM_LEVELS[level]
  const limit = teamLimit(level, setup.limit)
  const enabled = (id: string) => agents.some(a => a.id === id)
  const options = data?.roles ?? []
  const slotsReady = slots.every(([key]) => options.some(r => r.id === setup[key] && enabled(r.agent)))
  const distinct = new Set(slots.map(([key]) => setup[key])).size === 3
  const planReady = !!plan && slots.every(([slot]) => {
    const r = plan[slot]
    return r.id === `ai-${slot}` && !!r.name.trim() && !!r.instructions.trim() && usable.some((a) => a.id === r.agent)
  })
  const baseProblem = !data ? '역할을 불러오고 있습니다.' :
    inspectionOnly(text) ? '조사만 요청할 때는 일반 대화로 보내거나 팀 구성을 사용하세요.' :
    (data.active + 2 > MAX_JOBS) ? '협업에 필요한 두 자리가 비면 시작할 수 있습니다.' :
    view.state === 'requires_action' || view.state === 'running' || view.teamId ? '진행 중인 작업이 끝나면 시작할 수 있습니다.' :
    attached ? '첨부가 포함된 초안입니다. 첨부를 빼고 프로젝트 안의 파일 경로를 적어 주세요.' :
    text.length > 16000 ? '목표를 16,000자 이내로 줄여 주세요.' : ''
  const choiceProblem = aiMode
    ? (plan ? (planReady ? '' : '역할 이름·지침과 사용할 CLI·모델을 확인하세요.') : '')
    : (!slotsReady ? '사용할 수 있는 역할을 선택하세요.' :
      !distinct ? '구현, 검토, 테스트에 서로 다른 역할을 지정하세요.' : '')
  const problem = planning ? 'AI가 팀 구성을 정하는 중입니다.' : baseProblem || planError || choiceProblem
  const blocked = busy || submitting || planning || locked || !text.trim() || !!baseProblem || (aiMode ? (!!plan && !planReady) : !!choiceProblem)
  const makePlan = async () => {
    if (!text.trim() || planning || busy) return
    setPlanning(true)
    setPlanError('')
    try {
      const result = await window.wwg.teamPlan({ key: view.key, prompt: text, level })
      setPlan(result)
      setPlanGoal(text)
      choose({ ...setup, limit: teamLimit(level, result.limit) })
    } catch (err) {
      setPlanError(errorText(err))
    } finally {
      setPlanning(false)
    }
  }
  const updateRole = (slot: TeamSlot, role: Role) => setPlan((old) => old ? { ...old, [slot]: role } : old)
  const changeLevel = (next: TeamLevel) => {
    setLevel(next)
    choose({ ...setup, limit: TEAM_LEVELS[next].defaultLimit })
    setPlanError('')
  }
  const launch = async () => {
    if (busy || submitting || locked || planning) return
    if (aiMode && !plan) { void makePlan(); return }
    if (blocked) return
    setSubmitting(true)
    try {
      const input: Extract<DeskAction, { type: 'team' }> = aiMode && plan
        ? { type: 'team', key: view.key, prompt: text, build: plan.build.id, review: plan.review.id, test: plan.test.id, limit, level, roles: { build: plan.build, review: plan.review, test: plan.test } }
        : { type: 'team', key: view.key, prompt: text, ...setup, limit, level }
      if (await start(input)) clear()
    } finally {
      setSubmitting(false)
    }
  }
  return <>
    <div className="desk-pane team-setup">
      <div className="desk-line"><h3>자동 협업</h3><button className="quiet" onClick={roles}>역할 설정 <Glyph name="arrowUpRight" size={12} /></button></div>
      <p className="team-brief">{agentName(view.agent, agents)}가 계획을 세우고 결과를 정리합니다. 구현이 끝나면 협업 수준에 따라 검토·테스트하고, 필요하면 재수정합니다.</p>
      <div className="team-folder" title={view.dir}><Glyph name="folder" size={13} />{folderName(view.dir)}{view.worktree && ' · ' + view.worktree.branch}</div>
      <label className="desk-field">함께 해결할 일
        <textarea aria-label="협업 목표" maxLength={16000} disabled={busy || locked} value={text} autoFocus
          placeholder="원하는 결과와 확인할 조건을 적으세요." onChange={e => edit(e.target.value)} />
      </label>
      <div className="team-level" role="group" aria-label="협업 수준">
        <div className="team-level-head"><strong>협업 수준</strong><small>{levelSpec.summary}</small></div>
        <div className="team-level-buttons">
          {TEAM_LEVEL_ORDER.map((id) => (
            <button key={id} type="button" className={'team-level-btn' + (level === id ? ' is-on' : '')} aria-pressed={level === id}
              disabled={busy || planning} title={TEAM_LEVELS[id].summary} onClick={() => changeLevel(id)}>
              {TEAM_LEVELS[id].name}
            </button>
          ))}
        </div>
      </div>
      <label className="team-ai-toggle" title="목표를 보고 AI가 구현·검토·테스트 역할과 각 역할의 CLI·모델을 제안합니다. 제안은 시작 전에 고칠 수 있습니다.">
        <input type="checkbox" checked={aiMode} disabled={busy || planning} onChange={(e) => { setAiMode(e.target.checked); setPlanError('') }} />
        <span>AI가 역할과 모델 정하기</span>
      </label>
      {aiMode ? (
        <div className="team-ai">
          {!plan ? (
            <div className="team-ai-empty">
              <p>목표를 바탕으로 {agentName(view.agent, agents)} · {view.model ?? '기본 모델'}이(가) 구현·검토·테스트 역할의 이름, 지침과 사용할 CLI·모델을 정합니다.</p>
              <button type="button" className="button" disabled={!text.trim() || planning || busy} onClick={() => void makePlan()}>
                <Glyph name="bolt" size={12} />{planning ? 'AI가 구성하는 중…' : 'AI 팀 구성'}
              </button>
              {planError && <p className="desk-error" role="alert">{planError}</p>}
            </div>
          ) : (
            <>
              <div className="team-plan-head">
                <div>
                  <strong>AI가 제안한 팀 구성</strong>
                  {plan.summary && <p>{plan.summary}</p>}
                  {planGoal !== text && <small role="status">목표가 바뀌었습니다. 다시 구성하거나 이대로 시작하세요.</small>}
                </div>
                <div className="team-plan-actions">
                  <button type="button" className="quiet" disabled={planning || busy || !text.trim()} onClick={() => void makePlan()}>{planning ? '구성 중…' : '다시 구성'}</button>
                  <button type="button" className="quiet" disabled={planning || busy} onClick={() => { setAiMode(false); setPlan(null); setPlanError('') }}>직접 고르기</button>
                </div>
              </div>
              {planError && <p className="desk-error" role="alert">{planError}</p>}
              <div className="team-plan-roles">
                {slots.map(([slot, label]) => (
                  <PlanRoleEditor key={slot} label={label} role={plan[slot]} agents={usable} disabled={busy || planning || submitting} onChange={(role) => updateRole(slot, role)} />
                ))}
              </div>
              <label className="desk-field team-plan-limit">자동 재수정
                <select aria-label="자동 재수정" value={limit} disabled={busy || planning || levelSpec.maxLimit === 0} onChange={e => choose({ ...setup, limit: Number(e.target.value) })}>
                  {[0, 1, 2].filter((n) => n >= levelSpec.minLimit && n <= levelSpec.maxLimit).map((n) => (
                    <option key={n} value={n}>{n === 0 ? '하지 않음' : '최대 ' + n + '회'}</option>
                  ))}
                </select>
              </label>
            </>
          )}
        </div>
      ) : (
        <div className="team-roles">
          {slots.map(([key, label]) => <label key={key} className="desk-field">{label}
            <select aria-label={label + ' 역할'} value={setup[key]} disabled={busy} onChange={e => choose({ ...setup, [key]: e.target.value })}>
              {!options.some(r => r.id === setup[key]) && <option value={setup[key]} disabled>역할 선택</option>}
              {options.map(r => <option key={r.id} value={r.id} disabled={!enabled(r.agent)}>{r.name} · {agentName(r.agent, agents)}{r.model && ' · ' + r.model}</option>)}
            </select>
          </label>)}
          <label className="desk-field">자동 재수정
            <select aria-label="자동 재수정" value={limit} disabled={busy || levelSpec.maxLimit === 0} onChange={e => choose({ ...setup, limit: Number(e.target.value) })}>
              {[0, 1, 2].filter((n) => n >= levelSpec.minLimit && n <= levelSpec.maxLimit).map((n) => (
                <option key={n} value={n}>{n === 0 ? '하지 않음' : '최대 ' + n + '회'}</option>
              ))}
            </select>
          </label>
        </div>
      )}
      <small>결함이 발견되면 같은 구현자에게 의견을 돌려보냅니다. 승인은 평소처럼 직접 확인하고, 판정이 불분명하면 자동 수정을 멈춥니다.</small>
    </div>
    <footer>
      <small role="status">{problem || (aiMode && !plan ? 'AI 팀 구성을 누르면 역할과 모델을 먼저 제안합니다. 확인한 뒤 시작하세요.' : '에이전트 요청 ' + teamRequestCount(level, limit) + '회 · 선택한 계정의 사용량이 차감될 수 있습니다.')}</small>
      <button className="button button-primary" disabled={blocked} onClick={() => void launch()}>
        <Glyph name={aiMode && !plan ? 'bolt' : 'play'} size={12} />{planning ? '구성 중…' : aiMode && !plan ? 'AI 팀 구성' : '협업 시작'}</button>
    </footer>
  </>
}

export function teamLabel(job: Job) {
  if (!job.team) return ''
  const { stage, round, outcome, level } = job.team
  const spec = TEAM_LEVELS[level ?? 'standard']
  if (outcome) return outcomeLabel(outcome, job.team.board, level)
  if (ended(job.status)) return STATUSES[job.status]
  if (job.status === 'waiting') return '승인·답변 필요'
  if (job.team.board?.inspect && stage === 'inspect') return '팀 조사 · ' + job.team.board.tasks.length + '개 작업'
  if (job.team.board && stage === 'build') return '팀 구현 · ' + job.team.board.tasks.length + '개 작업'
  return (round ? round + '차 수정 · ' : '') + (stage === 'review' && spec.checks.length > 1 && !job.team.board?.inspect ? '검토와 테스트' : stageLabel(stage, job.team.board))
}

export function TeamTimeline({ root, jobs, views, agents, open }: {
  root: Job; jobs: Job[]; agents?: AgentChoice[]; views: Record<string, SessionView>; open: (step: Job) => void
}) {
  return <div className="team-progress" aria-label="협업 진행 상황">
    <div className="desk-line" role="status"><strong>{teamLabel(root)}</strong><small>{root.team?.board?.inspect ? '조사 전용' : <>{TEAM_LEVELS[root.team?.level ?? 'standard'].name} · 재수정 {root.team?.round} / {root.team?.limit}회</>}</small></div>
    <LeadBoard root={root} jobs={jobs} views={views} agents={agents} open={open} />
    {jobs.filter(j => j.group === root.id && j.step).map(j => {
      const view = j.key && views[j.key]
      const stage = stageLabel(j.step!.stage, root.team?.board)
      const decision = j.step!.verdict
      const status = decision === 'pass' ? '통과' : decision === 'fix' ? root.team?.board?.inspect ? '근거 확인 필요' : '수정 요청' : decision === 'blocked' ? '확인 필요' : STATUSES[j.status]
      const color = decision && decision !== 'pass' ? 'waiting' : j.status
      return <div className="team-step" key={j.id}>
        <button className="quiet" onClick={() => open(j)}>
          <span>{j.step!.taskId && '#' + j.step!.taskId + ' '}{j.step!.fallback && '대체 · '}{j.step!.round && !['report','fix'].includes(j.step!.stage) ? j.step!.round + '차 · ' : ''}{stage}{j.step!.stage === 'fix' && ' ' + j.step!.round + '회차'}</span>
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
