import { useMemo } from 'react'
import { Glyph } from './Mark'
import { StateDot } from './SessionList'
import { activeSessions, requestLabel, progressLabel, showActivePanel, titleOf, type AppState } from './store'

// 여러 세션이 동시에 돌 때만 오른쪽 아래에 나타난다. 지금 보는 세션도 넣는다.
export function ActiveSessions({ state, onSelect }: { state: AppState; onSelect: (key: string) => void }) {
  const sessions = useMemo(() => {
    const active = activeSessions(state)
    return showActivePanel(active) ? active.map((v) => ({ key: v.key, title: titleOf(state, v) })) : []
  }, [state.remoteRows, state.rowVersion, state.lists])
  if (!sessions.length) return null
  return (
    <section className="active" aria-label="실행 중인 세션">
      <h2>
        <Glyph name="activity" size={13} />
        <span>실행 중인 세션</span>
        <span className="count">{sessions.length}</span>
      </h2>
      <ul>
        {sessions.map(({ key, title }, i) => {
          const v = state.views[key]
          const badge = requestLabel(v)
          return (
            <li key={v.key}>
              <button className="active-row" title={i < 9 ? `⌘${i + 1}` : undefined} aria-current={v.key === state.selected ? 'true' : undefined} onClick={() => onSelect(v.key)}>
                <span className="active-main">
                  <StateDot state={v.state} />
                  <span className="row-title">{title}</span>
                  {badge && <span className="badge badge-wait">{badge}</span>}
                  {v.summary.todoTotal > 0 && <span className="active-count">{progressLabel(v.summary.todoDone, v.summary.todoTotal)}</span>}
                  {i < 9 && <kbd className="active-key">⌘{i + 1}</kbd>}
                </span>
                {v.summary.todoTotal > 0 && <progress aria-label="할 일 진행도" value={v.summary.todoDone} max={v.summary.todoTotal} />}
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
