import { memo, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type SyntheticEvent } from 'react'
import { ruleLabel } from '../../shared/allowRules'
import { contextLabels } from '../../shared/context-window'
import { tokenNumber, tokenSummary } from '../../shared/turn-tokens'
import { formatCost } from '../../shared/usage'
import { CLAUDE, type AgentChoice, type BgTask, type FileChange, type GitInfo, type ModelChoice, type SessionView, type SubagentRun } from '../../shared/types'
import { cliValue, switchCli, type CliChoice } from './cli'
import { errorText, findModel, freshSession, modelStatus } from './chatLogic'
import { DiffLines, DiffView, useDiff } from './DiffView'
import { EffortSelect } from './EffortSelect'
import { formState } from './formState'
import { PermissionSelect, permissionChoices } from './PermissionSelect'
import { Glyph } from './Mark'
import { modelOptions, visibleModels } from './models'
import { STATE_LABEL, StateDot } from './SessionList'
import { isBusy, type SummaryRun } from './sessionActivity'
import { completedSpeed, liveReading } from './TurnMeter'
import { useStored } from './stored'
import { FILE_PAGE, closedSections, filePage, fileRange, goalToggle, progressLabel } from './store'

const TASK_LABEL: Record<BgTask['status'], string> = { running: '실행 중', completed: '완료', failed: '실패', stopped: '중지' }

export function useModels(view: SessionView | null) {
  const key = view?.key
  const cli = view && cliValue(view)
  // 새 세션의 선택 창이 첫 렌더에서 이전 CLI의 목록을 기억하지 않게 한다.
  const [loaded, setLoaded] = useState<{ key: string; cli: string; result: ModelChoice[] | 'error' }>()
  const result = loaded && loaded.key === key && loaded.cli === cli ? loaded.result : null
  const models = Array.isArray(result) ? result : []
  const status = modelStatus(result)
  // 모델 목록은 사용 CLI마다 다르다. CLI나 모델이 바뀔 때와 묶음을 열 때 다시 읽는다. 늦게 온 예전 답은 버린다
  const [reload, setReload] = useState(0)
  useLayoutEffect(() => {
    setLoaded(undefined)
    if (!key || !cli) return
    let live = true
    const save = (result: ModelChoice[] | 'error') => live && setLoaded({ key, cli, result })
    window.wwg.models(key).then(list => save(modelOptions(list)), () => save('error'))
    return () => {
      live = false
    }
  }, [key, view?.model, cli, reload])
  return { models, status, failed: result === 'error', retry: () => setReload((n) => n + 1) }
}

function diffTotals(changes: FileChange[]) {
  let added = 0
  let deleted = 0
  let counted = false
  for (const c of changes) {
    if (c.added !== null) {
      added += c.added
      counted = true
    }
    if (c.deleted !== null) {
      deleted += c.deleted
      counted = true
    }
  }
  return counted ? { added, deleted } : null
}

function Info({ view, displayState, clis, hidden, modelState, onResult, compactAt }: { displayState?: SessionView['state']; compactAt?: number | null; view: SessionView; clis: CliChoice[]; hidden: string[]; modelState: ReturnType<typeof useModels>; onResult: (work: () => Promise<string | null>) => void }) {
  const { models, status, retry } = modelState
  const [error, setError] = useState<string | null>(null)
  const change = (work: Promise<void>) => {
    setError(null)
    work.catch((err) => setError(errorText(err)))
  }
  const current = findModel(models, view.model)
  const busy = !!view.outbox || !!view.teamId || isBusy(displayState ?? view.state)
  // 대화 기록은 CLI마다 따로 있어서, 다른 CLI로는 아직 대화가 없는 새 세션만 바꿀 수 있다. Claude Code의 연결끼리는 언제든 바꾼다
  const context = contextLabels(view)
  const stream = liveReading(view)
  const speed = completedSpeed(view)
  const fresh = freshSession(view)

  const modelRow = (
    <>
      <dt id="model-label">모델</dt>
      <dd className="model-choice">
        {status ? (
          <>
            {view.model && <div>{view.model}</div>}
            <span role="status">{status}</span>
            {modelState.failed && <button className="button button-small" onClick={retry}>다시 읽기</button>}
          </>
        ) : (
          <select id="rail-model" aria-labelledby="model-label" disabled={busy} title={busy ? '실행이 끝난 뒤에 바꿀 수 있습니다' : undefined} value={current?.value ?? view.model ?? ''} onChange={(e) => change(window.wwg.setModel(view.key, e.target.value))}>
            {!current && <option value={view.model ?? ''}>{view.model ?? '기본 모델'}</option>}
            {visibleModels(models, hidden, current).map((m) => <option key={m.value} value={m.value}>{m.displayName}</option>)}
          </select>
        )}
      </dd>
    </>
  )

  return (
    <>
      <dl className="info">
        <dt>폴더</dt>
        <dd title={view.dir}>{view.dir.split('/').filter(Boolean).at(-1) ?? view.dir}</dd>
        <dt>브랜치</dt>
        <dd>{view.git?.branch ?? '—'}</dd>
        {view.worktree && (
          <>
            <dt>워크트리</dt>
            <dd className="worktree">
              <span title={view.worktree.path}>{view.worktree.path.split('/').at(-1)}</span>
              {/* 지우면 이 세션은 닫힌다. 변경이 남아 있으면 메인 프로세스가 한 번 더 묻는다 */}
              {/* 합치기와 푸시는 메인 프로세스가 확인 창으로 묻고 나서 한다 */}
              <div className="worktree-actions">
                <button className="quiet" disabled={busy} title="이 브랜치를 원래 폴더의 브랜치에 합친다" onClick={() => onResult(() => window.wwg.mergeWorktree(view.key))}>합치기</button>
                <button className="quiet" disabled={busy} title="이 브랜치를 원격 저장소에 보낸다" onClick={() => onResult(() => window.wwg.pushWorktree(view.key))}>푸시</button>
                <button className="quiet" disabled={busy} title="워크트리를 지운다. 병합되지 않은 브랜치는 남긴다" onClick={() => onResult(() => window.wwg.removeWorktree(view.key))}>정리</button>
              </div>
            </dd>
          </>
        )}
        <dt><label htmlFor="rail-cli">사용 CLI</label></dt>
        <dd>
          {/* Claude Code의 연결을 바꾸면 쉬고 있는 프로세스를 닫고 다음 전송에서 같은 대화를 새 연결로 잇는다 */}
          <select id="rail-cli" value={cliValue(view)} disabled={busy} title={busy ? '실행이 끝난 뒤에 바꿀 수 있습니다' : fresh ? undefined : '대화를 시작한 세션은 다른 CLI로 바꿀 수 없습니다. 새 세션에서 골라 주세요.'} onChange={(e) => {
            const cli = clis.find((c) => c.value === e.target.value)
            if (cli) change(switchCli(view, cli))
          }}>
            {!clis.some((c) => c.value === cliValue(view)) && <option value={cliValue(view)} disabled>{view.provider ?? view.agent}</option>}
            {clis.map((c) => <option key={c.value} value={c.value} disabled={!fresh && c.agent !== view.agent}>{c.label}</option>)}
          </select>
        </dd>
        {/* 모델 목록을 알려 주지 않는 CLI는 자기 설정의 모델을 쓴다. 권한 선택지는 연결된 CLI에 맞춘다 */}
        {modelRow}
        {view.effortChoices.length > 0 && (
          <>
            <dt><label htmlFor="rail-effort">추론 강도</label></dt>
            <dd><EffortSelect id="rail-effort" view={view} disabled={busy} onChange={(value) => change(window.wwg.setEffort(view.key, value))} /></dd>
          </>
        )}
        {permissionChoices(view, models).length > 0 && (
          <>
            <dt><label htmlFor="rail-mode">권한</label></dt>
            <dd><PermissionSelect view={view} models={models} onError={setError} /></dd>
          </>
        )}
        {view.agent === CLAUDE && (current ?? findModel(models, 'default'))?.supportsFastMode && (
          <>
            <dt>패스트 모드</dt>
            <dd>
              <label className="rail-check" title="같은 모델에서 더 빠르게 응답합니다. 사용량이 더 들 수 있습니다">
                <input type="checkbox" checked={!!view.fastMode} onChange={(e) => change(window.wwg.setFastMode(view.key, e.target.checked))} />
                <span>{view.fastMode ? '켜짐' : '꺼짐'}</span>
              </label>
            </dd>
          </>
        )}
        <dt>컨텍스트</dt>
        <dd className="context-detail" title={context.title}>
          {context.counts && <strong>{context.counts}</strong>}
          {view.contextPercent !== null && <span className="meter">
            <span>{context.percent}</span>
            <progress aria-label="컨텍스트 사용량" value={view.contextPercent} max={100} />
          </span>}
          {context.remaining && <span>{context.remaining}</span>}
          {context.reported && <span className="report-time">{context.reported}</span>}
          {!context.counts && <span>{context.percent ? '토큰 수 미제공' : '미제공'}</span>}
        </dd>
        {compactAt !== undefined && <>
          <dt>자동 압축 설정</dt>
          <dd title="WWG의 길이 기준입니다. CLI 지원 여부에 따라 실제 압축 시점은 달라집니다.">{compactAt === null ? '끄기' : compactAt.toLocaleString('ko-KR') + ' 토큰'}</dd>
        </>}
        <dt>API 기준 예상</dt>
        <dd title={view.usage?.costUsd == null ? '이 CLI에서 세션의 달러 금액을 받지 못했습니다.' : '이 세션의 API 기준 예상 금액입니다. 실제 구독 청구액과 다를 수 있습니다.'}>
          {fresh ? '집계 전' : formatCost(view.usage?.costUsd ?? null)}
        </dd>
        {stream && <>
          <dt>{stream.source}</dt>
          <dd className="info-tokens" title={stream.title}>
            <span>{stream.phase}</span>
            {stream.rate && <span className="turn-rate">{stream.rate}</span>}
            {speed && <span className="turn-rate" title={speed.title}>{speed.label}</span>}
            <strong>{stream.output}</strong>
          </dd>
        </>}
        {view.turnUsage && <>
          <dt>{view.turnUsageInterim ? 'CLI 중간 보고' : '이번 요청'}</dt>
          <dd className="info-tokens info-turn" title={tokenSummary(view.turnUsage)}>
            <span>입력 {tokenNumber(view.turnUsage.inputTokens)}</span>
            {!!view.turnUsage.cachedTokens && <span className="turn-included">캐시 {tokenNumber(view.turnUsage.cachedTokens)} 포함</span>}
            <span>출력 {tokenNumber(view.turnUsage.outputTokens)}</span>
            {!!view.turnUsage.thoughtTokens && <span className="turn-included">추론 {tokenNumber(view.turnUsage.thoughtTokens)} 포함</span>}
            <strong>합계 {tokenNumber(view.turnUsage.totalTokens)} 토큰</strong>
            {!stream && speed && <span className="turn-rate" title={speed.title}>{speed.label}</span>}
          </dd>
        </>}
        <dt>세션 누적</dt>
        <dd className="info-tokens">{view.usage ? (
          <>
            <span>입력 {view.usage.inputTokens.toLocaleString('ko-KR')}</span>
            <span>출력 {view.usage.outputTokens.toLocaleString('ko-KR')}</span>
            <strong>합계 {(view.usage.inputTokens + view.usage.outputTokens).toLocaleString('ko-KR')}</strong>
          </>
        ) : '—'}</dd>
      </dl>
      {error && <p className="notice" role="alert">{error}</p>}
    </>
  )
}

// 이 폴더와 에이전트에 저장된 "항상 허용" 규칙. 규칙이 있을 때만 보인다
function AllowRules({ view }: { view: SessionView }) {
  const [error, setError] = useState<string | null>(null)
  const remove = (id: string) => {
    setError(null)
    window.wwg.removeAllowRule(view.key, id).catch((err) => setError(errorText(err)))
  }
  return (
    <>
      <summary>
        <Glyph name="shield" size={13} />
        <span>항상 허용</span>
        <span className="count">{view.allowRules.length}</span>
        <span className="rail-chevron" aria-hidden="true"><Glyph name="chevronRight" size={12} /></span>
      </summary>
      <ul className="rules">
        {view.allowRules.map((r) => (
          <li key={r.id}>
            <span className="rule-text" title={ruleLabel(r)}>{ruleLabel(r)}</span>
            <button className="button button-small" aria-label={`${ruleLabel(r)} 규칙 지우기`} onClick={() => remove(r.id)}>지우기</button>
          </li>
        ))}
      </ul>
      {error && <p className="notice" role="alert">{error}</p>}
    </>
  )
}

export type RailMode = 'summary' | 'diff'

// Diff 보기의 파일 하나. 펼쳤을 때만 diff를 읽는다
function FileSection({ sessionKey, path, children, git, startOpen }: { sessionKey: string; path: string; children: ReactNode; git: GitInfo | null; startOpen: boolean }) {
  const [open, setOpen] = useState(startOpen)
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="file-head" title={path}>
        <span className="disclosure-chevron" aria-hidden="true"><Glyph name="chevronRight" size={12} /></span>
        {children}
      </summary>
      {open && <FileBody sessionKey={sessionKey} path={path} git={git} />}
    </details>
  )
}

function FileBody({ sessionKey, path, git }: { sessionKey: string; path: string; git: GitInfo | null }) {
  return <div className="diff-body"><DiffLines {...useDiff(sessionKey, path, git)} /></div>
}

function Goal({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [label, setLabel] = useState<string | null>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    const measure = () => setLabel(goalToggle(expanded, el.scrollHeight, el.clientHeight))
    measure()
    const resize = new ResizeObserver(measure)
    resize.observe(el)
    return () => resize.disconnect()
  }, [expanded])
  return (
    <>
      <p ref={ref} className={expanded ? 'goal goal-open' : 'goal'} title={text}>{text}</p>
      {label && <button className="quiet goal-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{label}</button>}
    </>
  )
}

type FileRange = ReturnType<typeof fileRange>

const ChangedFiles = memo(function ChangedFiles({ sessionKey, git, mode, range, onRange, onDiff }: {
  sessionKey: string; git: GitInfo | null; mode: RailMode; range: FileRange; onRange: (range: FileRange) => void; onDiff: (path: string) => void
}) {
  if (!git?.isRepo) return <p className="none">git 저장소가 아닙니다</p>
  if (!git.changes.length) return <p className="none">변경 없음</p>
  const { shown, remaining } = filePage(git.changes, range.query, range.limit)
  const files = shown.map(({ path, dir, name, duplicate, added, deleted }, i) => {
    const header = (
      <>
        <span className={duplicate ? 'file-path file-duplicate' : 'file-path'}>
          <span className="file-dir">{dir}</span>
          <span className="file-name">{name}</span>
        </span>
        {added === null ? <span className="file-new">새 파일</span> : <span className="file-stat"><span className="plus">+{added}</span> <span className="minus">−{deleted}</span></span>}
      </>
    )
    return mode === 'diff'
      ? <FileSection key={path} sessionKey={sessionKey} path={path} git={git} startOpen={i < 3}>{header}</FileSection>
      : <li key={path}><button className="file" title={`${path} 변경 내용 보기`} onClick={() => onDiff(path)}>{header}</button></li>
  })
  return (
    <>
      {(git.changes.length > FILE_PAGE || range.query) && (
        <input className="file-search" type="text" placeholder="파일 이름 또는 경로 찾기" aria-label="파일 이름 또는 경로 찾기" value={range.query} onChange={(e) => onRange(fileRange(range, e.target.value))} />
      )}
      {!files.length ? <p className="none" role="status">찾은 파일이 없습니다</p> : mode === 'diff' ? files : <ul className="files">{files}</ul>}
      {remaining > 0 && <button className="quiet file-more" onClick={() => onRange(fileRange(range))}>{remaining > FILE_PAGE ? `다음 ${FILE_PAGE}개 보기 (남은 파일 ${remaining}개)` : `나머지 ${remaining}개 보기`}</button>}
    </>
  )
})

const SUBAGENT_LABEL: Record<SessionView['state'], string> = { running: '실행 중', requires_action: '응답 대기', idle: '완료', error: '오류' }

function SubagentTokens({ run }: { run: SubagentRun }) {
  const stream = liveReading(run)
  const speed = completedSpeed(run)
  if (stream) return <span className="subagent-tokens" title={stream.title}>
    <span>{stream.phase}</span>
    <strong>{stream.output}</strong>
    {stream.rate && <span className="turn-rate">{stream.rate}</span>}
    {speed && <span className="turn-rate" title={speed.title}>{speed.label}</span>}
  </span>
  const usage = run.turnUsage
  if (!usage || (usage.outputTokens == null && usage.totalTokens == null)) return null
  return <span className="subagent-tokens" title={tokenSummary(usage)}>
    {run.turnUsageInterim && <span>중간 보고</span>}
    {usage.outputTokens != null && <span>출력 {tokenNumber(usage.outputTokens)} 토큰</span>}
    {usage.totalTokens != null && <strong>합계 {tokenNumber(usage.totalTokens)} 토큰</strong>}
    {speed && <span className="turn-rate" title={speed.title}>{speed.label}</span>}
  </span>
}

type StartSubagent = (agent: string, title: string, task: string) => Promise<void>

// 요약과 Diff를 오가는 동안 부모별 위임 초안을 메모리에만 둔다.
const assignments = new Map<string, ReturnType<typeof newAssignment>>()
function newAssignment() {
  return formState({ agent: '', task: '', pending: false, error: '' })
}
export function releaseAssignment(key: string) {
  assignments.delete(key)
}
function SubagentStart({ parent, agents, onStart }: { parent: string; agents: AgentChoice[]; onStart?: StartSubagent }) {
  let draft = assignments.get(parent)
  if (!draft) assignments.set(parent, draft = newAssignment())
  const { read, update, subscribe } = draft
  const { task, agent, pending, error } = useSyncExternalStore(subscribe, read, read)
  const pick = agents.some(a => a.id === agent) ? agent : agent && task ? '' : agents[0]?.id ?? ''
  const submit = async () => {
    const text = read().task.trim()
    if (!text || !pick || !onStart || read().pending) return
    update({ pending: true, error: '' })
    try {
      await onStart(pick, text.split('\n')[0].slice(0, 60), text)
      update({ task: '', pending: false })
    } catch (err) {
      update({ error: errorText(err), pending: false })
    }
  }
  return (
    <form className="subagent-start" onSubmit={(e) => { e.preventDefault(); void submit() }}>
      <label className="subagent-field">
        <span>새 하위 에이전트</span>
        <select value={pick} disabled={pending} onChange={(e) => update({ agent:e.target.value, error:'' })} aria-label="하위 에이전트 CLI">
          {!pick && <option value="" disabled>CLI를 다시 선택하세요</option>}
          {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </label>
      <textarea
        aria-label="하위 에이전트에 맡길 일"
        placeholder="맡길 일을 적으세요. 부모 대화의 최근 맥락을 함께 넘깁니다."
        value={task}
        disabled={pending}
        maxLength={32000}
        onChange={(e) => update({ task:e.target.value, agent:pick || agent, error:'' })}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.nativeEvent.isComposing || e.keyCode === 229) return
          e.preventDefault()
          if (!e.repeat) void submit()
        }}
      />
      {error && <p role="alert" className="notice notice-error">{error}</p>}
      <div className="subagent-start-foot">
        <small>⌘Enter로 맡기기</small>
        <button type="submit" className="button button-small" disabled={!task.trim() || !pick || pending || !onStart}><Glyph name="plus" size={12} />{pending ? '시작 중…' : '맡기기'}</button>
      </div>
    </form>
  )
}

export function Rail({ view, displayState, inspecting, clis, hidden, modelState, mode, onMode, onResult, compactAt, agents = [], onOpenSubagent, onStartSubagent }: { displayState?: SessionView['state']; inspecting?: string | null; compactAt?: number | null; view: SessionView | null; modelState: ReturnType<typeof useModels>; clis: CliChoice[]; hidden: string[]; mode: RailMode; onMode: (mode: RailMode) => void; onResult: (work: () => Promise<string | null>) => void; agents?: AgentChoice[]; onOpenSubagent?: (run: SubagentRun) => void; onStartSubagent?: StartSubagent }) {
  const [diffPath, setDiffPath] = useState<string | null>(null) // diff를 띄운 파일. 세션을 바꾸면 App이 Rail을 새로 만들어 닫힌다
  const [range, setRange] = useState({ query: '', limit: FILE_PAGE })
  const [closed, setClosed] = useStored<string[]>('wwg.railClosed', [])
  const summary = useRef<HTMLDivElement>(null)
  const railId = useId()
  function reveal(id: 'todos' | 'files' | 'info') {
    const panel = summary.current?.querySelector<HTMLDetailsElement>(`[data-section="${id}"]`)
    if (!panel) return
    // 직접 펼쳐 기존 onToggle의 저장 및 모델 다시 읽기 동작을 공유한다.
    panel.open = true
    panel.querySelector('summary')?.focus({ preventScroll: true })
    panel.scrollIntoView({ block: 'start' })
  }
  const changes = view?.git?.changes ?? []
  const totals = useMemo(() => diffTotals(changes), [changes])
  if (!view) return <div className="rail-summary" />
  const context = contextLabels(view)
  const { goal, todos, todoDone, todoTotal } = view.summary
  const tasks = [...view.tasks].sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running'))
  const runningTasks = tasks.filter((t) => t.status === 'running').length
  const subagents: SummaryRun[] = view.subagents ?? []
  const runningSubagents = subagents.filter((r) => r.state === 'running' || r.state === 'requires_action').length
  const waitingSubagents = subagents.filter(r => r.state === 'requires_action').length
  const subagentAgents = agents.filter((a) => a.id !== CLAUDE)
  const canStartSubagent = !view.subagent && !view.teamId && subagentAgents.length > 0
  const folder = view.dir.split('/').filter(Boolean).at(-1) ?? view.dir
  const files = <ChangedFiles sessionKey={view.key} git={view.git} mode={mode} range={range} onRange={setRange} onDiff={setDiffPath} />
  const tabProps = (name: RailMode) => ({
    id: railId + '-tab-' + name,
    'aria-selected': name === mode,
    'aria-controls': railId + '-panel-' + name,
    tabIndex: name === mode ? 0 : -1,
    onClick: () => onMode(name),
  })
  const panelProps = (name: RailMode) => ({ id: railId + '-panel-' + name, 'aria-labelledby': railId + '-tab-' + name })
  const tabs = (
    <div className="rail-head">
      <div className="rail-tabs" role="tablist" aria-label="세션 정보" onKeyDown={e => {
        if (e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing) return
        const next = e.key === 'Home' ? 'summary' : e.key === 'End' ? 'diff'
          : e.key === 'ArrowLeft' || e.key === 'ArrowRight' ? mode === 'summary' ? 'diff' : 'summary' : null
        if (!next) return
        e.preventDefault()
        document.getElementById(tabProps(next).id)?.focus({ preventScroll: true })
        onMode(next)
      }}>
        <button type="button" role="tab" {...tabProps('summary')}>요약</button>
        <button type="button" role="tab" {...tabProps('diff')}>Diff{changes.length > 0 && <span className="count">{changes.length}</span>}</button>
      </div>
      <div role="tabpanel" {...panelProps(mode === 'summary' ? 'diff' : 'summary')} hidden />
    </div>
  )
  if (mode === 'diff') {
    return (
      <>
        {tabs}
        <div className="rail-summary rail-diff" role="tabpanel" {...panelProps('diff')} aria-label="변경 내용" tabIndex={0}>
          {changes.length > 0 && (
            <div className="rail-diff-bar">
              <span>변경 파일 {changes.length}개</span>
              {totals && <span className="file-stat"><span className="plus">+{totals.added}</span> <span className="minus">−{totals.deleted}</span></span>}
            </div>
          )}
          {files}
        </div>
      </>
    )
  }
  const section = (id: string, onOpen?: () => void) => {
    const open = !closed.includes(id)
    return {
      'data-section': id,
      open,
      onToggle: (e: SyntheticEvent<HTMLDetailsElement>) => {
        const next = e.currentTarget.open
        if (next === open) return
        setClosed((old) => closedSections(old, id, next))
        if (next) onOpen?.()
      },
    }
  }
  const activeTodo = todos.find((t) => t.status === 'in_progress')
  return (
    <>
      {tabs}
      <div ref={summary} className="rail-summary" role="tabpanel" {...panelProps('summary')} tabIndex={0}>
        {/* 세션 전체 맥락을 한눈에 파악하는 요약 스트립 */}
        <div className="rail-pulse">
          <div className="rail-pulse-head">
            <span className="rail-pulse-branch" title={view.git?.branch ? `${folder} · ${view.git.branch}` : view.dir}>
              <Glyph name={view.git?.branch ? 'branch' : 'folder'} size={12} />
              <span>{view.git?.branch ?? folder}</span>
            </span>
            <span className={`rail-pulse-state rail-state-${displayState ?? view.state}`}>
              <StateDot state={displayState ?? view.state} />
              <span>{view.compacting ? '압축 중' : STATE_LABEL[displayState ?? view.state]}</span>
            </span>
          </div>
          <div className="rail-metrics">
            <button title="할 일로 이동" onClick={() => reveal('todos')} className="rail-metric">
              <span className="rail-metric-label">진행</span>
              <strong className="rail-metric-value">{progressLabel(todoDone, todoTotal)}</strong>
            </button>
            <button title="변경된 파일로 이동" onClick={() => reveal('files')} className="rail-metric">
              <span className="rail-metric-label">변경</span>
              <strong className="rail-metric-value">
                {!view.git?.isRepo ? '—' : changes.length === 0 ? '0' : (
                  <>
                    <span>{changes.length}</span>
                    {totals && <span className="rail-metric-diff"><span className="plus">+{totals.added}</span><span className="minus">−{totals.deleted}</span></span>}
                  </>
                )}
              </strong>
            </button>
            <button title={context.title + ' · 세션 정보로 이동'} onClick={() => reveal('info')} className={view.contextPercent !== null && view.contextPercent >= 80 ? 'rail-metric rail-metric-warn' : 'rail-metric'}>
              <span className="rail-metric-label">컨텍스트</span>
              <strong className="rail-metric-value">{context.percent || (context.counts ? '사용량' : '—')}</strong>
            </button>
          </div>
          {context.counts && (
            <button className="rail-token-count" title={context.title + ' · 세션 정보로 이동'} onClick={() => reveal('info')}>
              <span>{context.previous ? '이전 컨텍스트' : '컨텍스트'}</span><strong>{context.counts}</strong>
            </button>
          )}
          {activeTodo && closed.includes('todos') && (
            <button className="rail-now" onClick={() => reveal('todos')} title={activeTodo.activeForm ?? activeTodo.content}>
              <span className="rail-now-icon" aria-hidden="true"><Glyph name="dotCircle" size={12} /></span>
              <span>{activeTodo.activeForm ?? activeTodo.content}</span>
            </button>
          )}
        </div>

        {(subagents.length > 0 || canStartSubagent) && (
          <details {...(subagents.length ? section('subagents') : { 'data-section':'subagents' })}>
            <summary>
              <Glyph name="users" size={13} />
              <span>하위 에이전트</span>
              {waitingSubagents > 0 && <span className="badge badge-wait" role="status">응답 {waitingSubagents}</span>}
              {subagents.length > 0 && <span className="count">{runningSubagents > 0 ? `${runningSubagents}/${subagents.length}` : subagents.length}</span>}
              <span className="rail-chevron" aria-hidden="true"><Glyph name="chevronRight" size={12} /></span>
            </summary>
            {subagents.length > 0 && (
              <ul className="subagents">
                {subagents.map((run) => (
                  <li key={run.key} className={`subagent-${run.state}`}>
                    <button type="button" className="subagent-row" aria-current={inspecting === run.key ? 'true' : undefined}
                      title={(run.title || '하위 에이전트') + (run.state === 'requires_action' ? ' · 승인·질문 보기' : ' · 대화 보기')}
                      onClick={() => onOpenSubagent?.(run)}>
                      <span aria-hidden="true"><StateDot state={run.state}/></span>
                      <span className="subagent-title">{run.title || '하위 에이전트'}</span>
                      <span className="subagent-state">{SUBAGENT_LABEL[run.state]}</span>
                      <span className="subagent-detail">
                        <span className="subagent-agent">{agents.find((a) => a.id === run.agent)?.name ?? run.agent}</span>
                        {run.queueLabel && <span className="subagent-queue">{run.queueLabel}</span>}
                        <SubagentTokens run={run} />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {canStartSubagent && <SubagentStart parent={view.key} agents={subagentAgents} onStart={onStartSubagent} />}
          </details>
        )}

        <details {...section('goal')}>
          <summary>
            <Glyph name="target" size={13} />
            <span>목표</span>
            <span className="rail-chevron" aria-hidden="true"><Glyph name="chevronRight" size={12} /></span>
          </summary>
          <Goal key={goal} text={goal ?? '—'} />
        </details>

        <details {...section('todos')}>
          <summary>
            <Glyph name="checkCircle" size={13} />
            <span>할 일</span>
            {todoTotal > 0 && <span className="count">{progressLabel(todoDone, todoTotal)}</span>}
            <span className="rail-chevron" aria-hidden="true"><Glyph name="chevronRight" size={12} /></span>
          </summary>
          {todoTotal === 0 ? <p className="none">할 일 없음</p> : (
            <>
              <progress aria-label="할 일 진행도" value={todoDone} max={todoTotal} />
              <ul className="todos">
                {todos.map((t, i) => (
                  <li key={i} aria-current={t.status === 'in_progress' ? 'step' : undefined} className={`todo-${t.status}`}>
                    <span className="todo-icon" aria-hidden="true">
                      <Glyph name={t.status === 'completed' ? 'checkCircle' : t.status === 'in_progress' ? 'dotCircle' : 'circle'} size={13} />
                    </span>
                    <span>{t.status === 'in_progress' ? (t.activeForm ?? t.content) : t.content}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </details>

        <details {...section('files')}>
          <summary>
            <Glyph name="file" size={13} />
            <span>변경된 파일</span>
            {changes.length > 0 && <span className="count">{changes.length}</span>}
            {totals && <span className="rail-summary-diff"><span className="plus">+{totals.added}</span> <span className="minus">−{totals.deleted}</span></span>}
            <span className="rail-chevron" aria-hidden="true"><Glyph name="chevronRight" size={12} /></span>
          </summary>
          {files}
        </details>

        {diffPath !== null && <DiffView sessionKey={view.key} path={diffPath} git={view.git} onClose={() => setDiffPath(null)} />}

        {tasks.length > 0 && (
          <details {...section('tasks')}>
            <summary>
              <Glyph name="parallel" size={13} />
              <span>백그라운드 작업</span>
              <span className="count">{runningTasks > 0 ? `${runningTasks}/${tasks.length}` : tasks.length}</span>
              <span className="rail-chevron" aria-hidden="true"><Glyph name="chevronRight" size={12} /></span>
            </summary>
            <ul className="tasks">
              {tasks.map((t) => (
                <li key={t.id} className={`task-${t.status}`}>
                  <span className="task-text" title={t.description}>{t.description || t.kind}</span>
                  <span className="task-kind">{t.kind}</span>
                  <span className="task-status">{TASK_LABEL[t.status]}</span>
                </li>
              ))}
            </ul>
          </details>
        )}

        <details {...section('info', modelState.retry)}>
          <summary>
            <Glyph name="sliders" size={13} />
            <span>정보</span>
            <span className="rail-chevron" aria-hidden="true"><Glyph name="chevronRight" size={12} /></span>
          </summary>
          <Info displayState={displayState} compactAt={compactAt} view={view} clis={clis} hidden={hidden} modelState={modelState} onResult={onResult} />
        </details>

        {view.allowRules.length > 0 && (
          <details {...section('rules')}><AllowRules view={view} /></details>
        )}
      </div>
    </>
  )
}
