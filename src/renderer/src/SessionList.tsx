import { useState } from 'react'
import { LOGIN_PROVIDER, type ProviderState } from '../../shared/providers'
import { CLAUDE, type AgentChoice, type OpenOptions, type Schedule, type SessionState } from '../../shared/types'
import { FolderSchedules } from './Schedules'
import { Gear } from './Settings'
import { LIST_PAGE, rowsFor, type AppState, type Row } from './store'

export const STATE_LABEL: Record<SessionState, string> = { running: '실행 중', requires_action: '응답 대기', idle: '대기', error: '오류' }

export function StateDot({ state }: { state: SessionState }) {
  return <span className={`dot dot-${state}`} role="img" aria-label={STATE_LABEL[state]} />
}

type Handlers = {
  onOpen: (dir: string, sessionId: string | null, agent?: string, options?: OpenOptions) => void
  onSelect: (key: string) => void
  onAddWorkspace: () => void
  onRemoveWorkspace: (dir: string) => void
  onFolderProvider: (dir: string, id: string) => void
  onShowSettings: () => void
  onFind: () => void
  onManage: (sessionId: string, title: string) => void // 이름 바꾸기·보관·삭제 창
  run: (work: Promise<unknown>) => void
}

function Folder({ dir, rows, selected, agents, providers, schedules, onOpen, onSelect, onRemoveWorkspace, onFolderProvider, onManage, run }: { dir: string; rows: Row[]; selected: string | null; agents: AgentChoice[]; providers: ProviderState; schedules: Schedule[] } & Handlers) {
  const [all, setAll] = useState(false)
  const [worktree, setWorktree] = useState(false)
  const options = worktree ? { worktree: true } : undefined
  const shown = all ? rows : rows.slice(0, LIST_PAGE)
  const name = dir.split('/').filter(Boolean).at(-1) ?? dir
  const others = agents.filter((a) => a.id !== CLAUDE)
  return (
    <section className="folder">
      <div className="folder-head">
        <span className="folder-name" title={dir}>{name}</span>
        {providers.providers.length > 1 && (
          // 이 폴더에서 새로 여는 Claude 세션이 쓸 프로바이더
          <select className="folder-provider" aria-label={`${name}의 기본 프로바이더`} title="새 Claude 세션의 프로바이더" value={providers.folders[dir] ?? LOGIN_PROVIDER} onChange={(e) => onFolderProvider(dir, e.target.value)}>
            {providers.providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
        <button className="icon-button" aria-label={`${name} 폴더를 목록에서 빼기`} title="목록에서 빼기 (폴더와 세션 기록은 지우지 않습니다)" onClick={() => onRemoveWorkspace(dir)}>×</button>
      </div>
      <ul className="rows">
        {shown.map((row) => (
          <li key={row.key ?? row.sessionId} className="row-line">
            <button
              className="row"
              aria-current={row.key !== null && row.key === selected ? 'true' : undefined}
              title={row.title}
              onClick={() => (row.key ? onSelect(row.key) : onOpen(dir, row.sessionId))}
              onContextMenu={(e) => {
                if (!row.sessionId) return
                e.preventDefault()
                onManage(row.sessionId, row.title)
              }}
            >
              <StateDot state={row.state} />
              <span className="row-title">{row.title}</span>
              {row.unread && <span className="unread" role="img" aria-label="새 결과" title="보지 않은 새 결과가 있습니다" />}
              {row.agent !== CLAUDE && <span className="row-agent">{agents.find((a) => a.id === row.agent)?.name ?? row.agent}</span>}
              {row.worktree && <span className="row-agent" title={`워크트리 ${row.worktree}`}>⑂</span>}
              {row.needsAnswer && <span className="badge">승인</span>}
            </button>
            {/* 아직 기록이 없는 새 세션은 바꾸거나 지울 것이 없다 */}
            {row.sessionId && <button className="icon-button row-more" aria-label={`${row.title} 관리`} title="이름 바꾸기, 보관, 삭제" onClick={() => onManage(row.sessionId!, row.title)}>⋯</button>}
          </li>
        ))}
      </ul>
      {rows.length > shown.length && <button className="quiet" onClick={() => setAll(true)}>더 보기 ({rows.length - shown.length})</button>}
      <div className="new-session">
        <button className="quiet" title="지금 보는 세션의 폴더에서는 ⌘N" onClick={() => onOpen(dir, null, undefined, options)}>+ 새 세션</button>
        {others.length > 0 && (
          // 고르면 바로 그 에이전트로 새 세션을 연다. 값은 늘 빈 칸으로 돌아온다
          <select className="quiet" aria-label={`${name}에서 다른 에이전트로 새 세션`} value="" onChange={(e) => e.target.value && onOpen(dir, null, e.target.value, options)}>
            <option value="">다른 에이전트</option>
            {others.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        )}
        <label className="worktree-toggle" title="새 세션을 새 브랜치의 git 워크트리에서 연다. 같은 폴더의 다른 세션과 파일이 겹치지 않는다">
          <input type="checkbox" checked={worktree} onChange={(e) => setWorktree(e.target.checked)} />워크트리
        </label>
      </div>
      <FolderSchedules dir={dir} schedules={schedules} agents={agents} run={run} />
    </section>
  )
}

export function SessionList({ state, notice, agents, providers, ...handlers }: { state: AppState; notice: string | null; agents: AgentChoice[]; providers: ProviderState } & Handlers) {
  return (
    <nav className="list" aria-label="세션 목록">
      {/* 창의 신호등 단추가 놓이는 자리. 여기를 잡고 창을 옮긴다 */}
      <div className="drag" />
      <button className="quiet find" onClick={handlers.onFind}>세션 찾기<kbd>⌘K</kbd></button>
      {/* 목록만 스크롤한다. 아래 줄은 늘 보인다 */}
      <div className="list-scroll">
        {notice && <p className="notice" role="alert">{notice}</p>}
        {state.workspaces.length === 0 && <p className="hint">폴더를 추가하면 그 폴더의 세션이 여기에 나옵니다.</p>}
        {state.workspaces.map((dir) => (
          <Folder key={dir} dir={dir} rows={rowsFor(state, dir)} selected={state.selected} agents={agents} providers={providers} schedules={state.schedules ?? []} {...handlers} />
        ))}
        <button className="quiet" onClick={handlers.onAddWorkspace}>+ 폴더 추가</button>
      </div>
      {/* 프로바이더, 스킬·플러그인, 사용량 같은 것은 모두 설정 화면에 있다 */}
      <div className="list-foot">
        <button className="quiet" onClick={handlers.onShowSettings}><Gear />설정<kbd>⌘,</kbd></button>
      </div>
    </nav>
  )
}
