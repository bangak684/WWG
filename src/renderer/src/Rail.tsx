import { useEffect, useState, type ReactNode } from 'react'
import type { ProviderView } from '../../shared/providers'
import { ruleLabel } from '../../shared/allowRules'
import { formatCost } from '../../shared/usage'
import { CLAUDE, type AgentChoice, type BgTask, type GitInfo, type ModelChoice, type PermissionModeChoice, type SessionView } from '../../shared/types'
import { cliChoices, cliValue } from './cli'
import { errorText } from './chatLogic'
import { DiffLines, DiffView, useDiff } from './DiffView'
import { progressLabel } from './store'

const MODE_LABEL: Record<PermissionModeChoice, string> = { default: '수동 승인', acceptEdits: '편집 자동 승인', plan: '계획', auto: '자동 판단' }
const TASK_LABEL: Record<BgTask['status'], string> = { running: '실행 중', completed: '완료', failed: '실패', stopped: '중지' }
const FILE_LIMIT = 50

// SDK의 모델 목록은 별칭('opus', 'claude-…[1m]')이고 세션이 알려 주는 모델은 풀린 이름이라 느슨하게 맞춘다
const findModel = (models: ModelChoice[], model: string | null) => models.find((m) => m.value === model || m.value.replace(/\[.*\]$/, '') === model)

function Info({ view, agents, providers, onNotice }: { view: SessionView; agents: AgentChoice[]; providers: ProviderView[]; onNotice: (text: string) => void }) {
  const [models, setModels] = useState<ModelChoice[]>([])
  const [error, setError] = useState<string | null>(null)
  // 모델 목록은 사용 CLI마다 다르다. CLI나 모델이 바뀔 때와 묶음을 열 때 다시 읽는다. 늦게 온 예전 답은 버린다
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let live = true
    window.wwg.models(view.key).then((list) => live && setModels(list), () => live && setModels([]))
    return () => {
      live = false
    }
  }, [view.key, view.model, view.agent, view.provider, reload])

  const change = (work: Promise<void>) => {
    setError(null)
    work.catch((err) => setError(errorText(err)))
  }
  const current = findModel(models, view.model)
  const modes = (Object.keys(MODE_LABEL) as PermissionModeChoice[]).filter((m) => m !== 'auto' || (current ?? findModel(models, 'default'))?.supportsAutoMode)
  const knownMode = modes.some((m) => m === view.permissionMode)
  const busy = view.state === 'running' || view.state === 'requires_action'
  const clis = cliChoices(agents, providers)
  // 대화 기록은 CLI마다 따로 있어서, 다른 CLI로는 아직 대화가 없는 새 세션만 바꿀 수 있다. Claude Code의 연결끼리는 언제든 바꾼다
  const fresh = view.key.startsWith('new:') && view.entries.length === 0
  const switchCli = async (value: string) => {
    const cli = clis.find((c) => c.value === value)
    if (!cli) return
    if (cli.agent !== view.agent) await window.wwg.setAgent(view.key, cli.agent)
    if (cli.provider) await window.wwg.setProvider(view.key, cli.provider)
  }

  const modelRow = (
    <>
      <dt><label htmlFor="rail-model">모델</label></dt>
      <dd>
        {models.length === 0 ? (
          (view.model ?? '기본 모델')
        ) : (
          <select id="rail-model" value={current?.value ?? view.model ?? ''} onChange={(e) => change(window.wwg.setModel(view.key, e.target.value))}>
            {!current && <option value={view.model ?? ''}>{view.model ?? '기본 모델'}</option>}
            {models.map((m) => <option key={m.value} value={m.value}>{m.displayName}</option>)}
          </select>
        )}
      </dd>
    </>
  )

  return (
    <details open onToggle={(e) => e.currentTarget.open && setReload((n) => n + 1)}>
      <summary>정보</summary>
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
              <button className="quiet" disabled={busy} title="이 브랜치를 원래 폴더의 브랜치에 합친다" onClick={() => change(window.wwg.mergeWorktree(view.key).then((text) => { if (text) onNotice(text) }))}>합치기</button>
              <button className="quiet" disabled={busy} title="이 브랜치를 원격 저장소에 보낸다" onClick={() => change(window.wwg.pushWorktree(view.key).then((text) => { if (text) onNotice(text) }))}>푸시</button>
              <button className="quiet" disabled={busy} title="워크트리를 지운다. 병합되지 않은 브랜치는 남긴다" onClick={() => change(window.wwg.removeWorktree(view.key).then((text) => { if (text) onNotice(text) }))}>정리</button>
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
        {(view.agent === CLAUDE || models.length > 0) && modelRow}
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
    </details>
  )
}

// 이 폴더와 에이전트에 저장된 "항상 허용" 규칙. 규칙이 있을 때만 보인다
function AllowRules({ view }: { view: SessionView }) {
  const [error, setError] = useState<string | null>(null)
  if (view.allowRules.length === 0) return null
  const remove = (id: string) => {
    setError(null)
    window.wwg.removeAllowRule(view.key, id).catch((err) => setError(errorText(err)))
  }
  return (
    <details open>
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
    </details>
  )
}

export type RailMode = 'summary' | 'diff'

// Diff 보기의 파일 하나. 펼쳤을 때만 diff를 읽는다
function FileSection({ sessionKey, path, stat, git, startOpen }: { sessionKey: string; path: string; stat: ReactNode; git: GitInfo | null; startOpen: boolean }) {
  const [open, setOpen] = useState(startOpen)
  const cut = path.replace(/\/$/, '').lastIndexOf('/') + 1
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="file-head" title={path}>
        <span className="file-dir">{path.slice(0, cut)}</span>
        <span className="file-name">{path.slice(cut)}</span>
        {stat}
      </summary>
      {open && <FileBody sessionKey={sessionKey} path={path} git={git} />}
    </details>
  )
}

function FileBody({ sessionKey, path, git }: { sessionKey: string; path: string; git: GitInfo | null }) {
  return <div className="diff-body"><DiffLines {...useDiff(sessionKey, path, git)} /></div>
}

export function Rail({ view, agents, providers, mode, onMode, onNotice }: { view: SessionView | null; agents: AgentChoice[]; providers: ProviderView[]; mode: RailMode; onMode: (mode: RailMode) => void; onNotice: (text: string) => void }) {
  const [diffPath, setDiffPath] = useState<string | null>(null) // diff를 띄운 파일. 세션을 바꾸면 App이 Rail을 새로 만들어 닫힌다
  if (!view) return <div className="rail-summary" />
  const { goal, todos, todoDone, todoTotal } = view.summary
  const changes = view.git?.changes ?? []
  const tasks = [...view.tasks].sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running'))
  const stat = (c: (typeof changes)[number]) => (c.added === null ? <span className="file-new">새 파일</span> : <span className="file-stat"><span className="plus">+{c.added}</span> <span className="minus">−{c.deleted}</span></span>)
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
          {!view.git?.isRepo ? <p className="none">git 저장소가 아닙니다</p> : changes.length === 0 ? <p className="none">변경 없음</p> : (
            changes.slice(0, FILE_LIMIT).map((c, i) => <FileSection key={c.path} sessionKey={view.key} path={c.path} stat={stat(c)} git={view.git} startOpen={i < 3} />)
          )}
          {changes.length > FILE_LIMIT && <p className="none">외 {changes.length - FILE_LIMIT}개</p>}
        </div>
      </>
    )
  }
  return (
    <>
    {tabs}
    <div className="rail-summary" role="tabpanel" aria-label="요약">
      <details open>
        <summary>목표</summary>
        <p className="goal" title={goal ?? undefined}>{goal ?? '—'}</p>
      </details>

      <details open>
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

      <details open>
        <summary>변경된 파일{changes.length > 0 && <span className="count">{changes.length}</span>}</summary>
        {!view.git?.isRepo ? <p className="none">git 저장소가 아닙니다</p> : changes.length === 0 ? <p className="none">변경 없음</p> : (
          <ul className="files">
            {changes.slice(0, FILE_LIMIT).map((c) => {
              const cut = c.path.replace(/\/$/, '').lastIndexOf('/') + 1
              return (
                <li key={c.path}>
                  <button className="file" title={`${c.path} 변경 내용 보기`} onClick={() => setDiffPath(c.path)}>
                    <span className="file-dir">{c.path.slice(0, cut)}</span>
                    <span className="file-name">{c.path.slice(cut)}</span>
                    {stat(c)}
                  </button>
                </li>
              )
            })}
            {changes.length > FILE_LIMIT && <li className="none">외 {changes.length - FILE_LIMIT}개</li>}
          </ul>
        )}
      </details>

      {diffPath !== null && <DiffView sessionKey={view.key} path={diffPath} git={view.git} onClose={() => setDiffPath(null)} />}

      <Info view={view} agents={agents} providers={providers} onNotice={onNotice} />

      <AllowRules view={view} />

      <details open>
        <summary>하위 에이전트·작업</summary>
        {tasks.length === 0 ? <p className="none">실행 중인 작업 없음</p> : (
          <ul className="tasks">
            {tasks.map((t) => (
              <li key={t.id} className={`task-${t.status}`}>
                <span className="task-text" title={t.description}>{t.description || t.kind}</span>
                <span className="task-kind">{t.kind}</span>
                <span className="task-status">{TASK_LABEL[t.status]}</span>
              </li>
            ))}
          </ul>
        )}
      </details>
    </div>
    </>
  )
}
