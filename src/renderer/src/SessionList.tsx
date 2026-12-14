import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { MultiSettings } from '../../shared/multi'
import { LOGIN_PROVIDER, type ProviderState } from '../../shared/providers'
import { formatTotalCost, formatTokens, type Usage } from '../../shared/usage'
import { CLAUDE, type AgentChoice, type OpenOptions, type Schedule, type SessionState } from '../../shared/types'
import { FolderSchedules } from './Schedules'
import { Gear } from './Settings'
import { rowFocusStep } from './shortcuts'
import { LIST_MIN, ago, folderLimit, LIST_PAGE, rowDetails, SORTS, openId, type sessionList, type newSessionTarget, type AppState, type Found, type Row, type Sort } from './store'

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
  onShowUsage: () => void
  onSort: (sort: Sort) => void
  onFind: () => void
  onManage: (sessionId: string, title: string) => void // 이름 바꾸기·고정·보관·삭제 창
  onToggleFolder: (dir: string) => void
  run: (work: Promise<unknown>) => void
}

export function OpenError({ error, retry }: { error: string; retry: () => void }) {
  return <div className="notice open-error" role="alert">{error} <button className="button" onClick={retry}>다시 시도</button></div>
}

// 세션 한 줄. folder는 고정한 세션처럼 폴더 밖에 모아 보일 때 붙이는 폴더 이름이다
function RowLine({ dir, row, selected, agents, folder, onOpen, onSelect, onManage }: { dir: string; row: Row; selected: string | null; agents: AgentChoice[]; folder?: string } & Pick<Handlers, 'onOpen' | 'onSelect' | 'onManage'>) {
  const details = rowDetails(row, agents, folder)
  return (
    <li className={folder ? 'row-line row-group' : 'row-line'}>
      <button
        className="row"
        disabled={row.opening === true}
        data-opening={row.opening === true ? openId(dir, row.sessionId) : undefined}
        aria-current={row.key !== null && row.key === selected ? 'true' : undefined}
        title={row.title}
        onClick={() => (row.key ? onSelect(row.key) : onOpen(dir, row.sessionId))}
        onContextMenu={(e) => {
          if (!row.sessionId) return
          e.preventDefault()
          onManage(row.sessionId, row.title)
        }}
      >
        <span className="row-main">
          <StateDot state={row.state} />
          <span className="row-title">{row.title}</span>
          {row.opening === true && <span className="row-time" role="status">여는 중…</span>}
          {row.unread && <span className="unread" role="img" aria-label="새 결과" title="보지 않은 새 결과가 있습니다" />}
          {row.badge && <span className={row.state === 'error' ? 'badge badge-error' : 'badge'}>{row.badge}</span>}
        </span>
        {details && <span className="row-meta" title={row.worktree ? `${details} · ${row.worktree}` : details}>{details}</span>}
        {row.opening !== true && !folder && row.state === 'idle' && row.lastModified !== undefined && <span className="row-time">{ago(row.lastModified, Date.now())}</span>}
      </button>
      {typeof row.opening === 'string' && <OpenError error={row.opening} retry={() => onOpen(dir, row.sessionId)} />}
      {/* 아직 기록이 없는 새 세션은 바꾸거나 지울 것이 없다 */}
      {row.sessionId && <button className="icon-button row-more" aria-label={`${row.title} 관리`} title="이름 바꾸기, 고정, 보관, 삭제" onClick={() => onManage(row.sessionId!, row.title)}>⋯</button>}
    </li>
  )
}

// 폴더와 상관없이 맨 위에 모아 보이는 세션(확인 필요, 작업 중, 고정). 줄마다 폴더 이름이 붙는다
function Group({ name, found, selected, agents, onOpen, onSelect, onManage }: { name: string; found: Found[]; selected: string | null; agents: AgentChoice[] } & Pick<Handlers, 'onOpen' | 'onSelect' | 'onManage'>) {
  if (!found.length) return null
  return (
    <section className="folder" aria-label={`${name} 세션`}>
      <div className="folder-head"><span className="folder-name">{name}</span></div>
      <ul className="rows">
        {found.map(({ dir, row }) => <RowLine key={row.key ?? row.sessionId} dir={dir} row={row} selected={selected} agents={agents} folder={dir.split('/').filter(Boolean).at(-1) ?? dir} onOpen={onOpen} onSelect={onSelect} onManage={onManage} />)}
      </ul>
    </section>
  )
}

function Folder({ dir, rows, empty, waiting, wanted, open, selected, agents, providers, schedules, onOpen, onSelect, onRemoveWorkspace, onFolderProvider, onManage, onToggleFolder, run }: { dir: string; rows: Row[]; empty: boolean; waiting: number; wanted: string | null; open: boolean; selected: string | null; agents: AgentChoice[]; providers: ProviderState; schedules: Schedule[] } & Handlers) {
  const [limit, setLimit] = useState(LIST_PAGE)
  const count = useMemo(() => folderLimit(rows, limit, selected, wanted), [rows, limit, selected, wanted])
  useLayoutEffect(() => {
    if (count > limit) setLimit(count)
  }, [count, limit])
  const shown = rows.slice(0, count)
  const name = dir.split('/').filter(Boolean).at(-1) ?? dir
  return (
    <section className="folder">
      <div className="folder-head">
        <button className="folder-name" aria-expanded={open} title={dir} onClick={() => onToggleFolder(dir)}>
          {name}
          {!open && waiting > 0 && <span className="unread" role="img" aria-label={`확인할 세션 ${waiting}개`} />}
        </button>
        {providers.providers.length > 1 && (
          // 이 폴더에서 새로 여는 Claude 세션이 쓸 프로바이더
          <select className="folder-provider" aria-label={`${name}의 기본 사용 CLI`} title="이 폴더에서 새로 여는 Claude Code 세션의 연결" value={providers.folders[dir] ?? LOGIN_PROVIDER} onChange={(e) => onFolderProvider(dir, e.target.value)}>
            {providers.providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
        <button className="icon-button" aria-label={`${name} 폴더를 Finder에서 열기`} title="Finder에서 열기" onClick={() => run(window.wwg.openWorkspace(dir))}>↗</button>
        <button className="icon-button" aria-label={`${name} 폴더를 목록에서 빼기`} title="목록에서 빼기 (폴더와 세션 기록은 지우지 않습니다)" onClick={() => onRemoveWorkspace(dir)}>×</button>
      </div>
      {open && (
        <>
          {empty && <p className="hint">아직 세션이 없습니다</p>}
          <ul className="rows">
            {shown.map((row) => <RowLine key={row.key ?? row.sessionId} dir={dir} row={row} selected={selected} agents={agents} onOpen={onOpen} onSelect={onSelect} onManage={onManage} />)}
          </ul>
          {rows.length > shown.length && <button className="quiet" onClick={() => setLimit(count + LIST_PAGE)}>더 보기 ({rows.length - shown.length})</button>}
          <FolderSchedules dir={dir} schedules={schedules} agents={agents} run={run} />
        </>
      )}
    </section>
  )
}

// 목록 아래에 늘 붙어 있는 새 세션 줄. 지금 보는 세션의 폴더에서 열고, 폴더가 여럿이면 고를 수 있다
type NewSessionProps = { target: ReturnType<typeof newSessionTarget>; onPick: (dir: string) => void; onWorktree: (worktree: boolean) => void }

function NewSession({ state, agents, target, onPick, onWorktree, onOpen }: { state: Pick<AppState, 'workspaces' | 'opening'>; agents: AgentChoice[] } & NewSessionProps & Pick<Handlers, 'onOpen'>) {
  if (!target) return null
  const { dir, options } = target
  const status = (agent?: string) => state.opening[openId(dir, null, agent, options)]
  const start = (agent?: string) => onOpen(dir, null, agent, options)
  const name = (d: string) => d.split('/').filter(Boolean).at(-1) ?? d
  const others = agents.filter((a) => a.id !== CLAUDE)
  return (
    <>
      {state.workspaces.length > 1 && (
        <label className="list-sort">
          새 세션 폴더
          <select value={dir} title={dir} onChange={(e) => onPick(e.target.value)}>
            {state.workspaces.map((d) => <option key={d} value={d}>{name(d)}</option>)}
          </select>
        </label>
      )}
      <div className="new-session">
        <button className="quiet" title={`${dir}에서 새 세션 (⌘N)`} disabled={status() === true} onClick={() => start()}>{status() === true ? '여는 중…' : '+ 새 세션'}</button>
        {others.length > 0 && (
          // 고르면 바로 그 에이전트로 새 세션을 연다. 값은 늘 빈 칸으로 돌아온다
          <select className="quiet" aria-label={`${name(dir)}에서 다른 CLI로 새 세션`} value="" onChange={(e) => e.target.value && start(e.target.value)}>
            <option value="">다른 CLI</option>
            {others.map((a) => <option key={a.id} value={a.id} disabled={status(a.id) === true}>{a.name}</option>)}
          </select>
        )}
        <label className="worktree-toggle" title="새 세션을 새 브랜치의 git 워크트리에서 연다. 같은 폴더의 다른 세션과 파일이 겹치지 않는다">
          <input type="checkbox" checked={!!options?.worktree} onChange={(e) => onWorktree(e.target.checked)} />워크트리
        </label>
      </div>
      {[{ id: undefined, name: 'Claude Code' }, ...others].map((agent) => {
        const result = status(agent.id)
        if (typeof result === 'string') return <OpenError key={agent.id ?? CLAUDE} error={`${agent.name} · ${result}`} retry={() => start(agent.id)} />
        if (result && agent.id) return <div key={agent.id} className="hint" role="status">{agent.name} 여는 중…</div>
        return null
      })}
    </>
  )
}

function Bars() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
      <path d="M6 20v-6M12 20V5M18 20v-9" />
    </svg>
  )
}

export function SessionList({ state, rows, agents, providers, pins, closed, sort, multi, usage, width, maxWidth, onWidth, hidden, newSession, ...handlers }: { state: Pick<AppState, 'workspaceStatus' | 'workspaces' | 'opening' | 'wanted' | 'selected' | 'schedules'>; rows: ReturnType<typeof sessionList>; agents: AgentChoice[]; providers: ProviderState; pins: string[]; closed: string[]; sort: Sort; multi: MultiSettings; usage: { today: Usage; month: Usage } | null; width: number; maxWidth: number; onWidth: (width: number) => void; hidden: boolean; newSession: NewSessionProps } & Handlers) {
  const resize = (w: number) => {
    const next = Math.round(Math.min(maxWidth, Math.max(LIST_MIN, w)))
    if (next !== width) onWidth(next)
  }
  const scroll = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (hidden || !state.selected) return
    // 상태 묶음과 폴더에 같은 행이 있으면 단축키 순서에 쓰는 폴더 쪽을 따른다.
    const matches = scroll.current!.querySelectorAll<HTMLElement>('.row[aria-current="true"]')
    matches[matches.length - 1]?.scrollIntoView({ block: 'nearest' })
  }, [hidden, state.selected, closed, sort, pins])
  useLayoutEffect(() => {
    // 열기에 실패해도 이전 선택으로 돌아가지 않고 다시 시도할 행을 남긴다.
    if (hidden || !state.wanted) return
    scroll.current!.querySelector(`[data-opening="${CSS.escape(state.wanted)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [hidden, state.wanted])
  const { waiting, working } = multi.groups ? rows : { waiting: [], working: [] }
  const group = { selected: state.selected, agents, onOpen: handlers.onOpen, onSelect: handlers.onSelect, onManage: handlers.onManage }
  return (
    <nav className="list" aria-label="세션 목록" hidden={hidden}>
      {/* 창의 신호등 단추가 놓이는 자리. 여기를 잡고 창을 옮긴다 */}
      <div className="drag" />
      <button className="quiet find" onClick={handlers.onFind}>세션 찾기<kbd>⌘K</kbd></button>
      <label className="list-sort">
        정렬
        <select value={sort} onChange={(e) => handlers.onSort(e.target.value as Sort)}>
          {SORTS.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
      {/* 목록만 스크롤한다. 아래 줄은 늘 보인다 */}
      <div className="list-scroll" ref={scroll} onKeyDown={(e) => {
        const step = rowFocusStep(e.nativeEvent)
        if (!step || !(e.target instanceof HTMLButtonElement) || !e.target.matches('.row')) return
        e.preventDefault()
        const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button.row:enabled')]
        buttons[buttons.indexOf(e.target) + step]?.focus()
      }}>
        {state.workspaceStatus === 'ready' && state.workspaces.length === 0 && <p className="hint">폴더를 추가하면 그 폴더의 세션이 여기에 나옵니다.</p>}
        {/* 상태 묶음의 세션은 잠깐 머물다 가므로 폴더에도 그대로 둔다 */}
        <Group name="확인 필요" found={waiting} {...group} />
        <Group name="작업 중" found={working} {...group} />
        <Group name="고정" found={rows.pinned} {...group} />
        {rows.folders.map((folder) => (
          <Folder key={folder.dir} wanted={state.wanted} {...folder} open={!closed.includes(folder.dir)} selected={state.selected} agents={agents} providers={providers} schedules={state.schedules ?? []} {...handlers} />
        ))}
      </div>
      {/* 사용량은 합계만 여기 두고, 누르면 설정의 사용량 표가 열린다. 나머지는 모두 설정 화면에 있다 */}
      <div className="list-foot">
        {/* 새 세션과 폴더 추가는 목록을 얼마나 내렸든 늘 여기 있다 */}
        <NewSession state={state} agents={agents} {...newSession} onOpen={handlers.onOpen} />
        <button className="quiet foot-add" onClick={handlers.onAddWorkspace}>+ 폴더 추가</button>
        <button className="quiet" title={usage ? `오늘 ${formatTokens(usage.today.inputTokens + usage.today.outputTokens)} 토큰 · 이번 달 ${formatTokens(usage.month.inputTokens + usage.month.outputTokens)} 토큰\nCLI가 알려 준 API 기준 예상 금액만 합산합니다. 실제 구독 청구액과 다를 수 있습니다.` : '폴더별, 사용 CLI별 토큰과 API 기준 예상 금액'} onClick={handlers.onShowUsage}>
          <Bars />사용량
          {usage && <span className="foot-usage">오늘 {formatTotalCost(usage.today)} · 이번 달 {formatTotalCost(usage.month)}</span>}
        </button>
        <button className="quiet" onClick={handlers.onShowSettings}><Gear />설정<kbd>⌘,</kbd></button>
      </div>
      {/* 목록과 대화 사이의 경계를 끌어 폭을 바꾼다. 글쇠로는 ← → */}
      <div
        className="list-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="목록 폭"
        aria-valuenow={width}
        aria-valuemin={LIST_MIN}
        aria-valuemax={maxWidth}
        tabIndex={0}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && resize(e.clientX)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') resize(width + (e.key === 'ArrowLeft' ? -16 : 16))
        }}
      />
    </nav>
  )
}
