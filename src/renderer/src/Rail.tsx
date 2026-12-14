import { useCallback, useEffect, useState } from 'react'
import type { ProviderView } from '../../shared/providers'
import { ruleLabel } from '../../shared/allowRules'
import { formatCost, formatTokens } from '../../shared/usage'
import { CLAUDE, type BgTask, type ModelChoice, type PermissionModeChoice, type SessionView } from '../../shared/types'
import { errorText } from './chatLogic'
import { DiffView } from './DiffView'
import { progressLabel } from './store'

const MODE_LABEL: Record<PermissionModeChoice, string> = { default: '수동 승인', acceptEdits: '편집 자동 승인', plan: '계획', auto: '자동 판단' }
const TASK_LABEL: Record<BgTask['status'], string> = { running: '실행 중', completed: '완료', failed: '실패', stopped: '중지' }
const FILE_LIMIT = 50

// SDK의 모델 목록은 별칭('opus', 'claude-…[1m]')이고 세션이 알려 주는 모델은 풀린 이름이라 느슨하게 맞춘다
const findModel = (models: ModelChoice[], model: string | null) => models.find((m) => m.value === model || m.value.replace(/\[.*\]$/, '') === model)

function Info({ view, agentName, providers, onNotice }: { view: SessionView; agentName: string; providers: ProviderView[]; onNotice: (text: string) => void }) {
  const [models, setModels] = useState<ModelChoice[]>([])
  const [error, setError] = useState<string | null>(null)
  // 모델 목록은 SDK가 뜬 뒤에만 읽을 수 있다. 세션이 모델을 알려 올 때와 묶음을 열 때 읽는다
  const loadModels = useCallback(() => {
    window.wwg.models(view.key).then(setModels, () => {})
  }, [view.key])
  useEffect(loadModels, [loadModels, view.model])

  const change = (work: Promise<void>) => {
    setError(null)
    work.catch((err) => setError(errorText(err)))
  }
  const current = findModel(models, view.model)
  const modes = (Object.keys(MODE_LABEL) as PermissionModeChoice[]).filter((m) => m !== 'auto' || (current ?? findModel(models, 'default'))?.supportsAutoMode)
  const knownMode = modes.some((m) => m === view.permissionMode)
  const busy = view.state === 'running' || view.state === 'requires_action'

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
    <details open onToggle={(e) => e.currentTarget.open && loadModels()}>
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
        {view.agent !== CLAUDE ? (
          <>
            <dt>에이전트</dt>
            <dd>{agentName}</dd>
            {/* 모델 목록을 알려 주는 에이전트(OpenCode 등)만 여기서 고른다. 권한 모드는 그 에이전트의 자기 설정을 따른다 */}
            {models.length > 0 && modelRow}
          </>
        ) : (
          <>
        <dt><label htmlFor="rail-provider">프로바이더</label></dt>
        <dd>
          {/* 바꾸면 쉬고 있는 프로세스를 닫고 다음 전송에서 같은 대화를 새 프로바이더로 잇는다 */}
          <select id="rail-provider" value={view.provider ?? ''} disabled={busy} title={busy ? '실행이 끝난 뒤에 바꿀 수 있습니다' : undefined} onChange={(e) => change(window.wwg.setProvider(view.key, e.target.value))}>
            {!providers.some((p) => p.id === view.provider) && <option value={view.provider ?? ''} disabled>{view.provider ?? '—'}</option>}
            {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </dd>
        {modelRow}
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
        <dt>비용</dt>
        <dd title="이 세션이 지금까지 쓴 추정 비용. 청구서가 아닙니다">{view.usage ? formatCost(view.usage.costUsd) : '—'}</dd>
        <dt>토큰</dt>
        <dd>{view.usage ? `입력 ${formatTokens(view.usage.inputTokens)} · 출력 ${formatTokens(view.usage.outputTokens)}` : '—'}</dd>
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

export function Rail({ view, agentName, providers, onNotice }: { view: SessionView | null; agentName: string; providers: ProviderView[]; onNotice: (text: string) => void }) {
  const [diffPath, setDiffPath] = useState<string | null>(null) // diff를 띄운 파일. 세션을 바꾸면 App이 Rail을 새로 만들어 닫힌다
  if (!view) return <div className="rail-summary" />
  const { goal, todos, todoDone, todoTotal } = view.summary
  const changes = view.git?.changes ?? []
  const tasks = [...view.tasks].sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running'))
  return (
    <div className="rail-summary">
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
                    {c.added === null ? <span className="file-new">새 파일</span> : <span className="file-stat"><span className="plus">+{c.added}</span> <span className="minus">−{c.deleted}</span></span>}
                  </button>
                </li>
              )
            })}
            {changes.length > FILE_LIMIT && <li className="none">외 {changes.length - FILE_LIMIT}개</li>}
          </ul>
        )}
      </details>

      {diffPath !== null && <DiffView sessionKey={view.key} path={diffPath} git={view.git} onClose={() => setDiffPath(null)} />}

      <Info view={view} agentName={agentName} providers={providers} onNotice={onNotice} />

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
  )
}
