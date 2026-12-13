import { useState } from 'react'
import type { SessionState } from '../../shared/types'
import { LIST_PAGE, rowsFor, type AppState, type Row } from './store'

export const STATE_LABEL: Record<SessionState, string> = { running: '실행 중', requires_action: '응답 대기', idle: '대기', error: '오류' }

export function StateDot({ state }: { state: SessionState }) {
  return <span className={`dot dot-${state}`} role="img" aria-label={STATE_LABEL[state]} />
}

type Handlers = {
  onOpen: (dir: string, sessionId: string | null) => void
  onSelect: (key: string) => void
  onAddWorkspace: () => void
  onRemoveWorkspace: (dir: string) => void
}

function Folder({ dir, rows, selected, onOpen, onSelect, onRemoveWorkspace }: { dir: string; rows: Row[]; selected: string | null } & Handlers) {
  const [all, setAll] = useState(false)
  const shown = all ? rows : rows.slice(0, LIST_PAGE)
  const name = dir.split('/').filter(Boolean).at(-1) ?? dir
  return (
    <section className="folder">
      <div className="folder-head">
        <span className="folder-name" title={dir}>{name}</span>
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
              {row.needsAnswer && <span className="badge">승인</span>}
            </button>
          </li>
        ))}
      </ul>
      {rows.length > shown.length && <button className="quiet" onClick={() => setAll(true)}>더 보기 ({rows.length - shown.length})</button>}
      <button className="quiet" onClick={() => onOpen(dir, null)}>+ 새 세션</button>
    </section>
  )
}

export function SessionList({ state, notice, ...handlers }: { state: AppState; notice: string | null } & Handlers) {
  return (
    <nav className="list" aria-label="세션 목록">
      {notice && <p className="notice" role="alert">{notice}</p>}
      {state.workspaces.length === 0 && <p className="hint">폴더를 추가하면 그 폴더의 Claude 세션이 여기에 나옵니다.</p>}
      {state.workspaces.map((dir) => (
        <Folder key={dir} dir={dir} rows={rowsFor(state, dir)} selected={state.selected} {...handlers} />
      ))}
      <div className="list-foot">
        <button className="quiet" onClick={handlers.onAddWorkspace}>+ 폴더 추가</button>
      </div>
    </nav>
  )
}
