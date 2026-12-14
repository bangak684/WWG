import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import type { ProviderState } from '../../shared/providers'
import { DEFAULT_MULTI, type MultiSettings } from '../../shared/multi'
import type { AgentChoice, LibraryItem, OpenOptions } from '../../shared/types'
import { totalOf, type Usage } from '../../shared/usage'
import { ActiveSessions } from './ActiveSessions'
import { Chat } from './Chat'
import { errorText } from './chatLogic'
import { Home } from './Home'
import { Palette } from './Palette'
import { Rail, type RailMode } from './Rail'
import { SessionList } from './SessionList'
import { SessionSheet } from './SessionSheet'
import { Settings, type Section } from './Settings'
import { applyLook, onSystemChange } from './applyLook'
import type { Look } from '../../shared/themes'
import { shortcutOf } from './shortcuts'
import { useStored } from './stored'
import { activeSessions, attention, initialState, reducer, staleSessions, stepRow, titleOf, visibleRows, workspaceOf, type Sort } from './store'

export function App() {
  const [state, dispatch] = useReducer(reducer, initialState)
  const [notice, setNotice] = useState<string | null>(null)
  const [agents, setAgents] = useState<AgentChoice[]>([])
  const [providers, setProviders] = useState<ProviderState>({ providers: [], folders: {}, secretsAvailable: false })
  const [settingsAt, setSettingsAt] = useState<Section | 'last' | null>(null) // 설정 화면과 처음 보일 구획
  const [multi, setMulti] = useState<MultiSettings>(DEFAULT_MULTI)
  const [usage, setUsage] = useState<{ today: Usage; month: Usage } | null>(null)
  const [managing, setManaging] = useState<{ sessionId: string; title: string } | null>(null)
  const [library, setLibrary] = useState<LibraryItem[]>([])
  const [showPalette, setShowPalette] = useState(false)
  const [look, setLook] = useState<Look>(window.wwg.look)
  // 화면 배치와 고정한 세션. 다음에 켤 때도 그대로다
  const [rail, setRail] = useStored('wwg.rail', true)
  const [railMode, setRailMode] = useStored<RailMode>('wwg.railMode', 'summary')
  const [list, setList] = useStored('wwg.list', true)
  const [listWidth, setListWidth] = useStored('wwg.listWidth', 240)
  const [pins, setPins] = useStored<string[]>('wwg.pins', [])
  const [closed, setClosed] = useStored<string[]>('wwg.closedFolders', [])
  const [sort, setSort] = useStored<Sort>('wwg.sort', 'recent')
  const [seed, setSeed] = useState<{ key: string; text: string } | null>(null) // 갈라낸 세션의 입력창에 채울 글
  const [findAt, setFindAt] = useState(0) // 대화 안 찾기를 연 때. 0이면 닫힘
  const latest = useRef(state)
  latest.current = state
  const worktreeDefault = useRef(false)
  worktreeDefault.current = multi.worktree

  // 실패한 요청은 목록 위에 한 줄로 알린다
  const run = useCallback((work: Promise<unknown>) => {
    setNotice(null)
    work.catch((err) => setNotice(errorText(err)))
  }, [])
  const refreshList = useCallback((dir: string) => run(window.wwg.sessions(dir).then((sessions) => dispatch({ type: 'list', dir, sessions }))), [run])
  const refreshUsage = useCallback(() => run(window.wwg.usage().then((report) => setUsage(totalOf(report)))), [run])
  const setWorkspaces = useCallback((dirs: string[]) => {
    dispatch({ type: 'workspaces', dirs })
    dirs.forEach(refreshList)
  }, [refreshList])

  useEffect(() => {
    run(window.wwg.workspaces().then(setWorkspaces))
    run(window.wwg.agents().then(setAgents))
    run(window.wwg.providers().then(setProviders))
    run(window.wwg.schedules().then((schedules) => dispatch({ type: 'event', event: { type: 'schedules', schedules } })))
    run(window.wwg.library().then(setLibrary))
    run(window.wwg.multiSettings().then(setMulti))
    refreshUsage()
    const unsubscribe = window.wwg.onEvent((event) => {
      dispatch({ type: 'event', event })
      // 차례가 끝나면 제목과 최근 순서가 바뀌므로 그 폴더의 목록을 다시 읽는다
      // 워크트리를 지워 세션이 빠졌을 때도 다시 읽는다. latest는 아직 이 이벤트 전의 상태다
      const changed = (event.type === 'patch' && event.patch.state === 'idle') || event.type === 'gone' ? latest.current.views[event.key] : undefined
      const dir = changed ? workspaceOf(changed) : undefined
      if (dir) refreshList(dir)
      if (event.type === 'patch' && event.patch.usage) refreshUsage() // 차례가 끝나 누적 사용량이 바뀌었다
    })
    // 다른 곳(터미널 등)에서 만든 세션을 창으로 돌아올 때 반영한다
    const onFocus = () => latest.current.workspaces.forEach(refreshList)
    window.addEventListener('focus', onFocus)
    return () => {
      unsubscribe()
      window.removeEventListener('focus', onFocus)
    }
  }, [run, refreshList, refreshUsage, setWorkspaces])

  const open = useCallback((dir: string, sessionId: string | null, agent?: string, options?: OpenOptions) => {
    run((options ? window.wwg.open(dir, sessionId, agent, options) : window.wwg.open(dir, sessionId, agent)).then((view) => dispatch({ type: 'opened', view })))
  }, [run])

  // 테마를 화면에 올리고, 밝기가 '시스템'이면 macOS의 밝기를 따라간다
  useEffect(() => {
    applyLook(look)
    return onSystemChange(() => applyLook(look))
  }, [look])
  const changeLook = useCallback((next: Look) => {
    setLook(next)
    run(window.wwg.setLook(next))
  }, [run])

  const toggleRail = useCallback(() => setRail((on) => !on), [setRail])
  const toggleList = useCallback(() => setList((on) => !on), [setList])
  const toggle = (id: string) => (ids: string[]) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id])

  const rewind = useCallback((key: string, entryId: string) => run(window.wwg.rewindFiles(key, entryId).then((text) => { if (text) setNotice(text) })), [run])
  const fork = useCallback((key: string, entryId: string) => {
    run(window.wwg.fork(key, entryId).then(({ view, text }) => {
      setSeed({ key: view.key, text })
      dispatch({ type: 'opened', view })
      refreshList(workspaceOf(view))
    }))
  }, [run, refreshList])

  // 단축키. 대화 상자가 떠 있을 때는 받지 않는다
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const shortcut = shortcutOf(e)
      if (!shortcut || document.querySelector('dialog[open]')) return
      const s = latest.current
      const view = s.selected ? s.views[s.selected] : undefined
      const request = view?.pending.find((p) => p.kind === 'permission')
      if (shortcut.type === 'find') setShowPalette(true)
      else if (shortcut.type === 'settings') setSettingsAt('last')
      else if (shortcut.type === 'rail') toggleRail()
      else if (shortcut.type === 'search') {
        if (!view) return
        setFindAt(Date.now())
      } else if (shortcut.type === 'step') {
        const target = stepRow(visibleRows(s, pins, closed, sort), s.selected, shortcut.delta)
        if (target?.row.key) dispatch({ type: 'select', key: target.row.key })
        else if (target) open(target.dir, target.row.sessionId)
      }
      else if (shortcut.type === 'list') {
        if (view) toggleList() // 세션을 고르기 전에는 목록을 접지 않는다
      }
      else if (shortcut.type === 'new') {
        const dir = view ? workspaceOf(view) : s.workspaces[0]
        if (dir) open(dir, null, undefined, worktreeDefault.current ? { worktree: true } : undefined)
      } else if (shortcut.type === 'jump') {
        const target = activeSessions(s)[shortcut.index]
        if (target) dispatch({ type: 'select', key: target.key })
      } else if (shortcut.type === 'interrupt') {
        if (view && (view.state === 'running' || view.state === 'requires_action')) run(window.wwg.interrupt(view.key))
      } else if (view && request) run(window.wwg.answer(view.key, request.id, { kind: shortcut.type === 'approve' ? 'allow' : 'deny' }))
      else return // 승인할 것이 없으면 입력창의 ⌘Enter를 막지 않는다
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [run, open, toggleRail, toggleList, pins, closed, sort])

  const view = state.selected ? (state.views[state.selected] ?? null) : null
  const select = (key: string) => dispatch({ type: 'select', key })
  const listOpen = list || !view // 세션을 고르기 전에는 목록이 있어야 한다
  const refreshAll = () => state.workspaces.forEach(refreshList)
  const newOptions = multi.worktree ? { worktree: true } : undefined

  // Dock 아이콘에 확인할 세션 수를 적는다(승인·질문 대기, 보지 않은 결과)
  const waitingCount = attention(state).waiting.length
  useEffect(() => {
    window.wwg.setBadge(Math.min(waitingCount, 999)).catch(() => {})
  }, [waitingCount])

  // 오래 쓰지 않은 세션을 보관함으로 옮긴다(설정에서 켰을 때만). 목록을 새로 읽을 때마다 본다
  const archiving = useRef(false)
  useEffect(() => {
    if (multi.archiveDays === null || archiving.current) return
    const ids = staleSessions(state, pins, multi.archiveDays, Date.now())
    if (!ids.length) return
    archiving.current = true
    Promise.all(ids.map((id) => window.wwg.archiveSession(id)))
      .then(() => `오래 쓰지 않은 세션 ${ids.length}개를 보관함으로 옮겼습니다.`, errorText)
      .then((text) => {
        archiving.current = false
        latest.current.workspaces.forEach(refreshList)
        setNotice(text) // 목록을 다시 읽으면 알림 줄이 지워지므로 그 뒤에 적는다
      })
    // 목록(state.lists)이 바뀔 때만 다시 본다
  }, [state.lists, multi.archiveDays, pins, refreshList])
  // 왼쪽 목록과 설정 화면이 같이 쓴다
  const addWorkspace = () => run(window.wwg.addWorkspace().then(setWorkspaces))
  const removeWorkspace = (dir: string) => run(window.wwg.removeWorkspace(dir).then(setWorkspaces))
  const folderProvider = (dir: string, id: string) => run(window.wwg.setFolderProvider(dir, id).then(setProviders))

  return (
    <div className={listOpen ? 'app' : 'app app-nolist'} style={{ gridTemplateColumns: `${listOpen ? `${listWidth}px ` : ''}minmax(0, 1fr)${rail ? (railMode === 'diff' ? ' clamp(380px, 42vw, 760px)' : ' 300px') : ''}` }}>
      <SessionList
        state={state}
        notice={notice}
        agents={agents}
        providers={providers}
        onFolderProvider={folderProvider}
        onShowSettings={() => setSettingsAt('last')}
        onShowUsage={() => setSettingsAt('usage')}
        sort={sort}
        onSort={setSort}
        multi={multi}
        usage={usage}
        onOpen={open}
        onFind={() => setShowPalette(true)}
        onManage={(sessionId, title) => setManaging({ sessionId, title })}
        pins={pins}
        closed={closed}
        onToggleFolder={(dir) => setClosed(toggle(dir))}
        width={listWidth}
        onWidth={setListWidth}
        hidden={!listOpen}
        run={run}
        onSelect={select}
        onAddWorkspace={addWorkspace}
        onRemoveWorkspace={removeWorkspace}
      />
      {!view && <Home state={state} onOpen={(dir, sessionId) => open(dir, sessionId, undefined, sessionId === null ? newOptions : undefined)} onSelect={select} onAddWorkspace={addWorkspace} />}
      {view && <Chat view={view} title={titleOf(state, view)} seed={seed?.key === view.key ? seed.text : ''} findAt={findAt} onCloseFind={() => setFindAt(0)} list={listOpen} onToggleList={toggleList} rail={rail} onToggleRail={toggleRail} onRewind={rewind} onFork={fork} />}
      <aside className="rail" aria-label="세션 요약" hidden={!rail}>
        {/* 세션을 바꾸면 모델 목록과 오류 표시를 새로 시작한다 */}
        <Rail key={view?.key ?? ''} view={view} providers={providers.providers} agents={agents} mode={railMode} onMode={setRailMode} onNotice={setNotice} />
        <ActiveSessions state={state} onSelect={select} />
      </aside>
      {showPalette && <Palette state={state} onPick={({ dir, row }) => (row.key ? select(row.key) : open(dir, row.sessionId))} onClose={() => setShowPalette(false)} />}
      {managing && <SessionSheet key={managing.sessionId} sessionId={managing.sessionId} title={managing.title} pinned={pins.includes(managing.sessionId)} onTogglePin={() => setPins(toggle(managing.sessionId))} onChanged={refreshAll} onClose={() => setManaging(null)} />}
      {settingsAt && (
        <Settings
          start={settingsAt === 'last' ? undefined : settingsAt}
          multi={multi}
          onMulti={(next) => {
            setMulti(next)
            run(window.wwg.setMultiSettings(next))
          }}
          look={look}
          onLook={changeLook}
          providers={providers}
          onProviders={setProviders}
          workspaces={state.workspaces}
          onAddWorkspace={addWorkspace}
          onRemoveWorkspace={removeWorkspace}
          onFolderProvider={folderProvider}
          library={library}
          onInstallLibrary={() => run(window.wwg.installLibrary().then((items) => items && setLibrary(items)))}
          onRemoveLibrary={(name) => run(window.wwg.removeLibrary(name).then(setLibrary))}
          onSessionsChanged={refreshAll}
          notice={notice}
          onClose={() => setSettingsAt(null)}
        />
      )}
    </div>
  )
}
