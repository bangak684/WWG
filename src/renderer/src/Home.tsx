import { useMemo, useState, type ReactNode } from 'react'
import { type AgentChoice, type OpenOptions } from '../../shared/types'
import { chatAgent } from '../../shared/desk'
import { formatTokens, type Usage } from '../../shared/usage'
import { Glyph, Mark } from './Mark'
import { OpenError, STATE_LABEL, StateDot } from './SessionList'
import { ago, allRows, openId, rowId, type AppState, type OpenSession } from './store'
import { agentName, boardRows, filters, folderName, type Filter } from './workspace'

type Props = {
  notice: ReactNode
  state: AppState
  options?: OpenOptions
  agents?: AgentChoice[]
  pins?: string[]
  today?: Usage
  folder?: string
  agent?: string
  onAgent?: (id: string) => void
  onPickFolder?: (dir: string) => void
  onWorktree?: (enabled: boolean) => void
  onTools?: (section: 'providers' | 'diagnostics' | 'usage') => void
  onHistory?: () => void
  onOpen: OpenSession
  onSelect: (key: string) => void
  onBatch?: () => void
  onAddWorkspace: () => void
}
export function Home({ notice, state, options, agents = [], pins = [], today, folder, agent = agents[0]?.id ?? '', onAgent, onPickFolder, onWorktree, onTools, onHistory, onOpen, onSelect, onAddWorkspace, onBatch }: Props) {
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(20)
  const dir = folder ?? state.workspaces[0]
  const status = dir && state.opening[openId(dir, null, agent, options)]
  const start = () => agent ? onOpen(dir, null, agent, options) : onTools?.('providers')
  // 스트리밍 글자마다 세션을 다시 정렬하지 않는다.
  const all = useMemo(() => allRows(state), [state.remoteRows, state.rowVersion, state.workspaces, state.lists, state.roleOverrides, state.unread, state.opening])
  const groups = useMemo(() => boardRows(all, pins, query, agents), [all, pins, query, agents])
  const shown = groups[filter]
  const historyOnly = !all.length && state.workspaces.some(dir => state.lists[dir]?.length)
  return (
    <main className="chat">
      <div className="drag" />
      <div className="board-scroll">
        <div className="board">
          {state.workspaceStatus !== 'ready' ? (
            <p className="none board-loading" role="status">{state.workspaceStatus === 'loading' ? '폴더 목록을 읽는 중…' : '폴더 목록을 읽지 못했습니다.'}</p>
          ) : !dir ? (
            <div className="welcome">
              <Mark size={56} />
              <h1>폴더를 추가해 시작하세요</h1>
              <p>프로젝트를 열면 기존 세션을 이어 가거나 원하는 CLI로 새 작업을 시작할 수 있습니다.</p>
              <div className="welcome-actions">
                <button className="button button-primary" onClick={onAddWorkspace}><Glyph name="plus" size={14} />폴더 추가</button>
                <button className="button" onClick={() => onTools?.('providers')}><Glyph name="terminal" size={14} />하네스 관리</button>
              </div>
              <div className="welcome-secondary">
                <button className="quiet" onClick={() => onOpen('', null, '@image')}><Glyph name="photo" size={13} />GPT 이미지 생성</button>
                <button className="quiet" onClick={() => onOpen('', null, '@desktop')}><Glyph name="chat" size={13} />ChatGPT 앱 새 세션</button>
              </div>
            </div>
          ) : (
            <>
              <header className="board-head">
                <div>
                  <h1>작업 공간</h1>
                  <p>폴더 {state.workspaces.length}개 · 사용 중인 CLI {agents.length}개</p>
                </div>
                <div className="board-meters">
                  {today && (
                    <button onClick={() => onTools?.('usage')} title="사용량과 구독 한도 보기">
                      <Glyph name="bars" size={13} />
                      <span>오늘 <b>{formatTokens(today.inputTokens + today.outputTokens)}</b> 토큰</span>
                    </button>
                  )}
                  <button onClick={() => onTools?.('diagnostics')}>
                    <Glyph name="activity" size={13} />
                    <span>오류 기록</span>
                  </button>
                </div>
              </header>
              <section className="launch" aria-label="새 세션">
                <div className="launch-fields">
                  <label>
                    <span><Glyph name="folder" size={13} />프로젝트</span>
                    <select disabled={chatAgent(agent)} aria-label="프로젝트 폴더" title={dir} value={dir} onChange={(e) => onPickFolder?.(e.target.value)}>
                      {state.workspaces.map((d) => <option key={d} value={d}>{state.workspaces.some((v) => v !== d && folderName(d) === folderName(v)) ? d : folderName(d)}</option>)}
                    </select>
                  </label>
                  <label>
                    <span><Glyph name="terminal" size={13} />에이전트</span>
                    <select aria-label="새 세션 에이전트" value={agent} onChange={(e) => onAgent?.(e.target.value)}>
                      <option value="@desktop">ChatGPT 앱</option>
                      <option value="@image">GPT 이미지</option>
                      {agents.map((a) => <option value={a.id} key={a.id}>{agentName(a.id, agents)}</option>)}
                    </select>
                  </label>
                  <button className="button button-primary" onClick={start} disabled={status === true || !agent}>
                    <span>{status === true ? '여는 중…' : '새 세션 열기'}</span>
                    <Glyph name="arrow" size={14} />
                  </button>
                </div>
                <div className="launch-foot">
                  <label>
                    <input type="checkbox" disabled={chatAgent(agent)} checked={!chatAgent(agent) && !!options?.worktree} onChange={(e) => onWorktree?.(e.target.checked)} />
                    <span>새 워크트리에서 시작</span>
                  </label>
                  <div className="launch-links">
                    {agents.length > 1 && <button className="batch-open" onClick={onBatch}><Glyph name="parallel" size={12} />여러 CLI로 열기</button>}
                    <button onClick={onAddWorkspace}>폴더 추가</button>
                    <button onClick={() => onTools?.('providers')}>하네스 관리</button>
                  </div>
                </div>
                {typeof status === 'string' && <OpenError error={status} retry={start} />}
              </section>
              <section className="board-list" aria-label="세션 현황">
                <div className="board-heading">
                  <h2>세션</h2>
                  <label className="board-search">
                    <Glyph name="search" size={14} />
                    <input type="search" placeholder="제목, 폴더, CLI 검색" aria-label="세션 필터" value={query} onChange={(e) => { setQuery(e.target.value); setLimit(20) }} />
                  </label>
                </div>
                <div className="board-filters">
                  {filters.map(([value, label]) => (
                    <button key={value} aria-pressed={value === filter} onClick={() => { setFilter(value); setLimit(20) }}>
                      {label}<span>{groups[value].length}</span>
                    </button>
                  ))}
                </div>
                <ul className="rows">
                  {shown.slice(0, limit).map(({ dir: path, row }) => {
                    const open = () => row.key ? onSelect(row.key) : onOpen(path, row)
                    const live = row.key ? state.views[row.key] : null
                    const task = live?.summary.todos.find((v) => v.status === 'in_progress')
                    const name = agentName(row.agent, agents)
                    const rowState = typeof row.opening === 'string' ? 'error' : row.state
                    return (
                      <li key={rowId(path, row)}>
                        <button className="board-row" data-state={rowState} onClick={open} disabled={row.opening === true} title={row.title + '\n' + path}>
                          <StateDot state={rowState} />
                          <span className="board-title">
                            <strong>{row.title}</strong>
                            <span>{row.subagent && '하위 · '}{folderName(path)}{row.worktree && ' · ' + row.worktree}{task && ' · ' + (task.activeForm || task.content)}</span>
                          </span>
                          <span className="board-agent">{name}</span>
                          <span className="board-status" data-state={rowState} data-hot={row.needsAnswer || row.unread || rowState === 'error'}>
                            {row.opening === true ? '여는 중…' : row.badge ?? (row.unread ? '새 결과' : row.state === 'idle' && row.lastModified ? ago(row.lastModified, Date.now()).replace(/^(?!방금$)(.+)$/, '$1 전') : STATE_LABEL[row.state])}
                          </span>
                        </button>
                        {typeof row.opening === 'string' && <OpenError error={row.opening} retry={open} />}
                      </li>
                    )
                  })}
                </ul>
                {shown.length > limit && <button className="quiet board-more" onClick={() => setLimit(limit + 20)}>더 보기 · {shown.length - limit}개 남음</button>}
                {!shown.length && <div className="board-none" role="status">
                  {query.trim() ? '검색과 일치하는 세션이 없습니다.' : filter !== 'all' ? '해당하는 세션이 없습니다.'
                    : historyOnly ? <>하위 세션은 작업함에 있습니다.
                      {onHistory && <button type="button" className="button button-small" aria-haspopup="dialog" onClick={onHistory}>하위 기록 열기</button>}
                    </> : '첫 세션을 열면 이곳에서 작업을 이어갈 수 있습니다.'}
                </div>}
              </section>
            </>
          )}
        </div>
      </div>
      {notice}
    </main>
  )
}
