import { memo, useLayoutEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react'
import { ruleLabel } from '../../shared/allowRules'
import { formatCost } from '../../shared/usage'
import { CLAUDE, type BgTask, type GitInfo, type ModelChoice, type PermissionModeChoice, type SessionView } from '../../shared/types'
import { cliValue, type CliChoice } from './cli'
import { errorText, findModel, freshSession, modelStatus } from './chatLogic'
import { DiffLines, DiffView, useDiff } from './DiffView'
import { visibleModels } from './models'
import { useStored } from './stored'
import { FILE_PAGE, closedSections, filePage, fileRange, goalToggle, progressLabel } from './store'

const MODE_LABEL: Record<PermissionModeChoice, string> = { default: '수동 승인', acceptEdits: '편집 자동 승인', plan: '계획', auto: '자동 판단' }
const TASK_LABEL: Record<BgTask['status'], string> = { running: '실행 중', completed: '완료', failed: '실패', stopped: '중지' }

export function useModels(view: SessionView | null) {
  const [result, setModels] = useState<ModelChoice[] | null | 'error'>(null)
  const models = Array.isArray(result) ? result : []
  const status = modelStatus(result)
  // 모델 목록은 사용 CLI마다 다르다. CLI나 모델이 바뀔 때와 묶음을 열 때 다시 읽는다. 늦게 온 예전 답은 버린다
  const [reload, setReload] = useState(0)
  const key = view?.key
  useLayoutEffect(() => {
    setModels(null)
    if (!key) return
    let live = true
    window.wwg.models(key).then((list) => live && setModels(list), () => live && setModels('error'))
    return () => {
      live = false
    }
  }, [key, view?.model, view?.agent, view?.provider, reload])
  return { models, status, failed: result === 'error', retry: () => setReload((n) => n + 1) }
}

function Info({ view, clis, hidden, modelState, onResult }: { view: SessionView; clis: CliChoice[]; hidden: string[]; modelState: ReturnType<typeof useModels>; onResult: (work: () => Promise<string | null>) => void }) {
  const { models, status, retry } = modelState
  const [error, setError] = useState<string | null>(null)
  const change = (work: Promise<void>) => {
    setError(null)
    work.catch((err) => setError(errorText(err)))
  }
  const current = findModel(models, view.model)
  const modes = (Object.keys(MODE_LABEL) as PermissionModeChoice[]).filter((m) => m !== 'auto' || (current ?? findModel(models, 'default'))?.supportsAutoMode)
  const knownMode = modes.some((m) => m === view.permissionMode)
  const busy = view.state === 'running' || view.state === 'requires_action'
  // 대화 기록은 CLI마다 따로 있어서, 다른 CLI로는 아직 대화가 없는 새 세션만 바꿀 수 있다. Claude Code의 연결끼리는 언제든 바꾼다
  const fresh = freshSession(view)
  const switchCli = async (value: string) => {
    const cli = clis.find((c) => c.value === value)
    if (!cli) return
    if (cli.agent !== view.agent) await window.wwg.setAgent(view.key, cli.agent)
    if (cli.provider) await window.wwg.setProvider(view.key, cli.provider)
  }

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
          <select id="rail-model" aria-labelledby="model-label" value={current?.value ?? view.model ?? ''} onChange={(e) => change(window.wwg.setModel(view.key, e.target.value))}>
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
              <button className="quiet" disabled={busy} title="이 브랜치를 원래 폴더의 브랜치에 합친다" onClick={() => onResult(() => window.wwg.mergeWorktree(view.key))}>합치기</button>
              <button className="quiet" disabled={busy} title="이 브랜치를 원격 저장소에 보낸다" onClick={() => onResult(() => window.wwg.pushWorktree(view.key))}>푸시</button>
              <button className="quiet" disabled={busy} title="워크트리를 지운다. 병합되지 않은 브랜치는 남긴다" onClick={() => onResult(() => window.wwg.removeWorktree(view.key))}>정리</button>
            </dd>
          </>
        )}
        <dt><label htmlFor="rail-cli">사용 CLI</label></dt>
        <dd>
          {/* Claude Code의 연결을 바꾸면 쉬고 있는 프로세스를 닫고 다음 전송에서 같은 대화를 새 연결로 잇는다 */}
          <select id="rail-cli" value={cliValue(view)} disabled={busy} title={busy ? '실행이 끝난 뒤에 바꿀 수 있습니다' : fresh ? undefined : '대화를 시작한 세션은 다른 CLI로 바꿀 수 없습니다. 새 세션에서 골라 주세요.'} onChange={(e) => change(switchCli(e.target.value))}>
            {!clis.some((c) => c.value === cliValue(view)) && <option value={cliValue(view)} disabled>{view.provider ?? view.agent}</option>}
            {clis.map((c) => <option key={c.value} value={c.value} disabled={!fresh && c.agent !== view.agent}>{c.label}</option>)}
          </select>
        </dd>
        {/* 모델 목록을 알려 주지 않는 CLI는 자기 설정의 모델을 쓴다. 권한 모드는 Claude Code만 여기서 바꾼다 */}
        {modelRow}
        {view.agent === CLAUDE && (
          <>
        <dt><label htmlFor="rail-mode">권한</label></dt>
        <dd>
          <select id="rail-mode" value={view.permissionMode ?? ''} onChange={(e) => change(window.wwg.setPermissionMode(view.key, e.target.value as PermissionModeChoice))}>
            {/* 설정에서 온 값(기본값이나 목록에 없는 모드)은 현재 항목으로만 보여 준다 */}
            {!knownMode && <option value={view.permissionMode ?? ''} disabled>{view.permissionMode ?? '설정 기본값'}</option>}
            {modes.map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
          </select>
        </dd>
          </>
        )}
        <dt>컨텍스트</dt>
        <dd className="meter">
          {view.contextPercent === null ? '—' : (
            <>
              <span>{Math.round(view.contextPercent)}%</span>
              <progress aria-label="컨텍스트 사용량" value={view.contextPercent} max={100} />
            </>
          )}
        </dd>
        <dt>API 기준 예상</dt>
        <dd title={view.usage?.costUsd == null ? '이 CLI에서 세션의 달러 금액을 받지 못했습니다.' : '이 세션의 API 기준 예상 금액입니다. 실제 구독 청구액과 다를 수 있습니다.'}>
          {fresh ? '집계 전' : formatCost(view.usage?.costUsd ?? null)}
        </dd>
        <dt>토큰</dt>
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
      <summary>항상 허용<span className="count">{view.allowRules.length}</span></summary>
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
      {label && <button className="quiet" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{label}</button>}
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

export function Rail({ view, clis, hidden, modelState, mode, onMode, onResult }: { view: SessionView | null; modelState: ReturnType<typeof useModels>; clis: CliChoice[]; hidden: string[]; mode: RailMode; onMode: (mode: RailMode) => void; onResult: (work: () => Promise<string | null>) => void }) {
  const [diffPath, setDiffPath] = useState<string | null>(null) // diff를 띄운 파일. 세션을 바꾸면 App이 Rail을 새로 만들어 닫힌다
  const [range, setRange] = useState({ query: '', limit: FILE_PAGE })
  const [closed, setClosed] = useStored<string[]>('wwg.railClosed', [])
  if (!view) return <div className="rail-summary" />
  const { goal, todos, todoDone, todoTotal } = view.summary
  const changes = view.git?.changes ?? []
  const tasks = [...view.tasks].sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running'))
  const files = <ChangedFiles sessionKey={view.key} git={view.git} mode={mode} range={range} onRange={setRange} onDiff={setDiffPath} />
  const tabs = (
    <div className="rail-tabs" role="tablist" aria-label="오른쪽에 보일 것">
      <button role="tab" aria-selected={mode === 'summary'} onClick={() => onMode('summary')}>요약</button>
      <button role="tab" aria-selected={mode === 'diff'} onClick={() => onMode('diff')}>Diff{changes.length > 0 && <span className="count">{changes.length}</span>}</button>
    </div>
  )
  if (mode === 'diff') {
    return (
      <>
        {tabs}
        <div className="rail-summary rail-diff" role="tabpanel" aria-label="변경 내용">
          {files}
        </div>
      </>
    )
  }
  const section = (id: string, onOpen?: () => void) => {
    const open = !closed.includes(id)
    return {
      open,
      onToggle: (e: SyntheticEvent<HTMLDetailsElement>) => {
        const next = e.currentTarget.open
        if (next === open) return
        setClosed((old) => closedSections(old, id, next))
        if (next) onOpen?.()
      },
    }
  }
  return (
    <>
    {tabs}
    <div className="rail-summary" role="tabpanel" aria-label="요약">
      <details {...section('goal')}>
        <summary>목표</summary>
        <Goal key={goal} text={goal ?? '—'} />
      </details>

      <details {...section('todos')}>
        <summary>할 일{todoTotal > 0 && <span className="count">{progressLabel(todoDone, todoTotal)}</span>}</summary>
        {todoTotal === 0 ? <p className="none">할 일 없음</p> : (
          <>
            <progress aria-label="할 일 진행도" value={todoDone} max={todoTotal} />
            <ul className="todos">
              {todos.map((t, i) => (
                <li key={i} className={`todo-${t.status}`}>
                  <span aria-hidden="true">{t.status === 'completed' ? '☑' : '☐'}</span>
                  <span>{t.status === 'in_progress' ? (t.activeForm ?? t.content) : t.content}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </details>

      <details {...section('files')}>
        <summary>변경된 파일{changes.length > 0 && <span className="count">{changes.length}</span>}</summary>
        {files}
      </details>

      {diffPath !== null && <DiffView sessionKey={view.key} path={diffPath} git={view.git} onClose={() => setDiffPath(null)} />}

      <details {...section('info', modelState.retry)}>
        <summary>정보</summary>
        <Info view={view} clis={clis} hidden={hidden} modelState={modelState} onResult={onResult} />
      </details>

      {view.allowRules.length > 0 && (
        <details {...section('rules')}><AllowRules view={view} /></details>
      )}

      {tasks.length > 0 && (
        <details {...section('tasks')}>
          <summary>하위 에이전트·작업</summary>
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
    </div>
    </>
  )
}
