import type { ReactNode } from 'react'
import type { OpenOptions } from '../../shared/types'
import { OpenError, STATE_LABEL, StateDot } from './SessionList'
import { KEYS } from './shortcuts'
import { ago, openId, recentRows, type AppState } from './store'

const nameOf = (dir: string) => dir.split('/').filter(Boolean).at(-1) ?? dir

// 세션을 고르기 전의 시작 화면. 하던 일을 잇거나 새로 시작하는 가장 짧은 길을 보인다
export function Home({ notice, state, options, onOpen, onSelect, onAddWorkspace }: { notice: ReactNode; state: AppState; options?: OpenOptions; onOpen: (dir: string, sessionId: string | null, agent?: string, options?: OpenOptions) => void; onSelect: (key: string) => void; onAddWorkspace: () => void }) {
  const recent = recentRows(state, 6)
  return (
    <main className="chat">
      <div className="drag" />
      <div className="home">
        {state.workspaceStatus !== 'ready' ? (
          <p className="none" role="status">{state.workspaceStatus === 'loading' ? '폴더 목록을 읽는 중…' : '폴더 목록을 읽지 못했습니다.'}</p>
        ) : state.workspaces.length === 0 ? (
          <>
            <h1>폴더를 추가해 시작하세요</h1>
            <div>
              <p className="none">작업할 폴더를 추가하면 그 폴더에서 Claude Code 세션을 열고, 전에 하던 세션도 이어서 할 수 있습니다.</p>
              <button className="button button-primary" onClick={onAddWorkspace}>폴더 추가</button>
            </div>
          </>
        ) : (
          <>
            <h1>이어서 할까요, 새로 시작할까요?</h1>
            <section aria-label="새 세션">
              <h2>새 세션</h2>
              <div className="home-new">
                {state.workspaces.slice(0, 6).map((dir) => {
                  const status = state.opening[openId(dir, null, undefined, options)]
                  const start = () => onOpen(dir, null, undefined, options)
                  return (
                    <div key={dir}>
                      <button className="button" title={dir} disabled={status === true} onClick={start}>{nameOf(dir)}{status === true && ' 여는 중…'}</button>
                      {typeof status === 'string' && <OpenError error={status} retry={start} />}
                    </div>
                  )
                })}
              </div>
            </section>
            {recent.length > 0 && (
              <section aria-label="최근 세션">
                <h2>최근 세션</h2>
                <ul className="rows">
                  {recent.map(({ dir, row }) => (
                    <li key={row.sessionId}>
                      <button className="row" disabled={row.opening === true} title={row.title} onClick={() => (row.key ? onSelect(row.key) : onOpen(dir, row.sessionId))}>
                        <StateDot state={row.state} />
                        <span className="row-title">{row.title}</span>
                        <span className="row-agent">{nameOf(dir)}</span>
                        <span className="row-time">{row.opening === true ? '여는 중…' : row.state === 'idle' ? ago(row.lastModified!, Date.now()) : STATE_LABEL[row.state]}</span>
                      </button>
                      {typeof row.opening === 'string' && <OpenError error={row.opening} retry={() => onOpen(dir, row.sessionId)} />}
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
      {notice}
    </main>
  )
}
