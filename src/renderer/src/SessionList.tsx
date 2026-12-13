import { useState } from 'react'
import { LOGIN_PROVIDER, type ProviderState } from '../../shared/providers'
import { CLAUDE, type AgentChoice, type SessionState } from '../../shared/types'
import { LIST_PAGE, rowsFor, type AppState, type Row } from './store'

export const STATE_LABEL: Record<SessionState, string> = { running: '실행 중', requires_action: '응답 대기', idle: '대기', error: '오류' }

export function StateDot({ state }: { state: SessionState }) {
  return <span className={`dot dot-${state}`} role="img" aria-label={STATE_LABEL[state]} />
}

type Handlers = {
  onOpen: (dir: string, sessionId: string | null, agent?: string) => void
  onSelect: (key: string) => void
  onAddWorkspace: () => void
  onRemoveWorkspace: (dir: string) => void
  onFolderProvider: (dir: string, id: string) => void
  onShowProviders: () => void
}

function Folder({ dir, rows, selected, agents, providers, onOpen, onSelect, onRemoveWorkspace, onFolderProvider }: { dir: string; rows: Row[]; selected: string | null; agents: AgentChoice[]; providers: ProviderState } & Handlers) {
  const [all, setAll] = useState(false)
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
          <li key={row.key ?? row.sessionId}>
            <button
              className="row"
              aria-current={row.key !== null && row.key === selected ? 'true' : undefined}
              title={row.title}
              onClick={() => (row.key ? onSelect(row.key) : onOpen(dir, row.sessionId))}
            >
              <StateDot state={row.state} />
              <span className="row-title">{row.title}</span>
              {row.agent !== CLAUDE && <span className="row-agent">{agents.find((a) => a.id === row.agent)?.name ?? row.agent}</span>}
              {row.needsAnswer && <span className="badge">승인</span>}
            </button>
          </li>
        ))}
      </ul>
      {rows.length > shown.length && <button className="quiet" onClick={() => setAll(true)}>더 보기 ({rows.length - shown.length})</button>}
      <div className="new-session">
        <button className="quiet" onClick={() => onOpen(dir, null)}>+ 새 세션</button>
        {others.length > 0 && (
          // 고르면 바로 그 에이전트로 새 세션을 연다. 값은 늘 빈 칸으로 돌아온다
          <select className="quiet" aria-label={`${name}에서 다른 에이전트로 새 세션`} value="" onChange={(e) => e.target.value && onOpen(dir, null, e.target.value)}>
            <option value="">다른 에이전트</option>
            {others.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        )}
      </div>
    </section>
  )
}

export function SessionList({ state, notice, agents, providers, ...handlers }: { state: AppState; notice: string | null; agents: AgentChoice[]; providers: ProviderState } & Handlers) {
  return (
    <nav className="list" aria-label="세션 목록">
      {notice && <p className="notice" role="alert">{notice}</p>}
      {state.workspaces.length === 0 && <p className="hint">폴더를 추가하면 그 폴더의 세션이 여기에 나옵니다.</p>}
      {state.workspaces.map((dir) => (
        <Folder key={dir} dir={dir} rows={rowsFor(state, dir)} selected={state.selected} agents={agents} providers={providers} {...handlers} />
      ))}
      <div className="list-foot">
        <button className="quiet" onClick={handlers.onAddWorkspace}>+ 폴더 추가</button>
        <button className="quiet" onClick={handlers.onShowProviders}>프로바이더</button>
      </div>
    </nav>
  )
}
