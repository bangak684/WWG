import { STATE_LABEL, StateDot } from './SessionList'
import { KEYS } from './shortcuts'
import { ago, recentRows, type AppState } from './store'

const nameOf = (dir: string) => dir.split('/').filter(Boolean).at(-1) ?? dir

// 세션을 고르기 전의 시작 화면. 하던 일을 잇거나 새로 시작하는 가장 짧은 길을 보인다
export function Home({ state, onOpen, onSelect, onAddWorkspace }: { state: AppState; onOpen: (dir: string, sessionId: string | null) => void; onSelect: (key: string) => void; onAddWorkspace: () => void }) {
  const recent = recentRows(state, 6)
  return (
    <main className="chat">
      <div className="home">
        <h1>{state.workspaces.length ? '이어서 할까요, 새로 시작할까요?' : '폴더를 추가해 시작하세요'}</h1>
        {state.workspaces.length === 0 ? (
          <div>
            <p className="none">작업할 폴더를 추가하면 그 폴더에서 Claude Code 세션을 열고, 전에 하던 세션도 이어서 할 수 있습니다.</p>
            <button className="button button-primary" onClick={onAddWorkspace}>폴더 추가</button>
          </div>
        ) : (
          <>
            <section aria-label="새 세션">
              <h2>새 세션</h2>
              <div className="home-new">
                {state.workspaces.slice(0, 6).map((dir) => <button key={dir} className="button" title={dir} onClick={() => onOpen(dir, null)}>{nameOf(dir)}</button>)}
              </div>
            </section>
            {recent.length > 0 && (
              <section aria-label="최근 세션">
                <h2>최근 세션</h2>
                <ul className="rows">
                  {recent.map(({ dir, row }) => (
                    <li key={row.sessionId}>
                      <button className="row" title={row.title} onClick={() => (row.key ? onSelect(row.key) : onOpen(dir, row.sessionId))}>
                        <StateDot state={row.state} />
                        <span className="row-title">{row.title}</span>
                        <span className="row-agent">{nameOf(dir)}</span>
                        <span className="row-time">{row.state === 'idle' ? ago(row.lastModified!, Date.now()) : STATE_LABEL[row.state]}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
        <dl className="keys">
          {KEYS.slice(0, 4).map(([keys, does]) => <div key={keys}><dt><kbd>{keys}</kbd></dt><dd>{does}</dd></div>)}
        </dl>
      </div>
    </main>
  )
}
