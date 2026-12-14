import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import type { ProviderState } from '../../shared/providers'
import type { AgentChoice, LibraryItem, OpenOptions } from '../../shared/types'
import { ActiveSessions } from './ActiveSessions'
import { Chat } from './Chat'
import { errorText } from './chatLogic'
import { Palette } from './Palette'
import { Rail } from './Rail'
import { SessionList } from './SessionList'
import { SessionSheet } from './SessionSheet'
import { Settings } from './Settings'
import { applyLook, onSystemChange } from './applyLook'
import type { Look } from '../../shared/themes'
import { shortcutOf } from './shortcuts'
import { useStored } from './stored'
import { activeSessions, initialState, reducer, titleOf, workspaceOf } from './store'

export function App() {
  const [state, dispatch] = useReducer(reducer, initialState)
  const [notice, setNotice] = useState<string | null>(null)
  const [agents, setAgents] = useState<AgentChoice[]>([])
  const [providers, setProviders] = useState<ProviderState>({ providers: [], folders: {}, secretsAvailable: false })
  const [showSettings, setShowSettings] = useState(false)
  const [managing, setManaging] = useState<{ sessionId: string; title: string } | null>(null)
  const [library, setLibrary] = useState<LibraryItem[]>([])
  const [showPalette, setShowPalette] = useState(false)
  const [look, setLook] = useState<Look>(window.wwg.look)
  // 화면 배치와 고정한 세션. 다음에 켤 때도 그대로다
  const [rail, setRail] = useStored('wwg.rail', true)
  const [list, setList] = useStored('wwg.list', true)
  const [listWidth, setListWidth] = useStored('wwg.listWidth', 240)
  const [pins, setPins] = useStored<string[]>('wwg.pins', [])
  const [closed, setClosed] = useStored<string[]>('wwg.closedFolders', [])
  const [seed, setSeed] = useState<{ key: string; text: string } | null>(null) // 갈라낸 세션의 입력창에 채울 글
  const latest = useRef(state)
  latest.current = state

  // 실패한 요청은 목록 위에 한 줄로 알린다
  const run = useCallback((work: Promise<unknown>) => {
    setNotice(null)
    work.catch((err) => setNotice(errorText(err)))
  }, [])
  const refreshList = useCallback((dir: string) => run(window.wwg.sessions(dir).then((sessions) => dispatch({ type: 'list', dir, sessions }))), [run])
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
    const unsubscribe = window.wwg.onEvent((event) => {
      dispatch({ type: 'event', event })
      // 차례가 끝나면 제목과 최근 순서가 바뀌므로 그 폴더의 목록을 다시 읽는다
      // 워크트리를 지워 세션이 빠졌을 때도 다시 읽는다. latest는 아직 이 이벤트 전의 상태다
      const changed = (event.type === 'patch' && event.patch.state === 'idle') || event.type === 'gone' ? latest.current.views[event.key] : undefined
      const dir = changed ? workspaceOf(changed) : undefined
      if (dir) refreshList(dir)
    })
    // 다른 곳(터미널 등)에서 만든 세션을 창으로 돌아올 때 반영한다
    const onFocus = () => latest.current.workspaces.forEach(refreshList)
    window.addEventListener('focus', onFocus)
    return () => {
      unsubscribe()
      window.removeEventListener('focus', onFocus)
    }
  }, [run, refreshList, setWorkspaces])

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
      else if (shortcut.type === 'settings') setShowSettings(true)
      else if (shortcut.type === 'rail') toggleRail()
      else if (shortcut.type === 'list') {
        if (view) toggleList() // 세션을 고르기 전에는 목록을 접지 않는다
      }
      else if (shortcut.type === 'new') {
        const dir = view ? workspaceOf(view) : s.workspaces[0]
        if (dir) open(dir, null)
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
  }, [run, open, toggleRail, toggleList])

  const view = state.selected ? (state.views[state.selected] ?? null) : null
  const select = (key: string) => dispatch({ type: 'select', key })
  const listOpen = list || !view // 세션을 고르기 전에는 목록이 있어야 한다
  const refreshAll = () => state.workspaces.forEach(refreshList)
  // 왼쪽 목록과 설정 화면이 같이 쓴다
  const addWorkspace = () => run(window.wwg.addWorkspace().then(setWorkspaces))
  const removeWorkspace = (dir: string) => run(window.wwg.removeWorkspace(dir).then(setWorkspaces))
  const folderProvider = (dir: string, id: string) => run(window.wwg.setFolderProvider(dir, id).then(setProviders))

  return (
    <div className={listOpen ? 'app' : 'app app-nolist'} style={{ gridTemplateColumns: `${listOpen ? `${listWidth}px ` : ''}minmax(0, 1fr)${rail ? ' 300px' : ''}` }}>
      <SessionList
        state={state}
        notice={notice}
        agents={agents}
        providers={providers}
        onFolderProvider={folderProvider}
        onShowSettings={() => setShowSettings(true)}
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
      <Chat view={view} title={view ? titleOf(state, view) : ''} seed={view && seed?.key === view.key ? seed.text : ''} list={listOpen} onToggleList={toggleList} rail={rail} onToggleRail={toggleRail} onRewind={rewind} onFork={fork} />
      <aside className="rail" aria-label="세션 요약" hidden={!rail}>
        {/* 세션을 바꾸면 모델 목록과 오류 표시를 새로 시작한다 */}
        <Rail key={view?.key ?? ''} view={view} providers={providers.providers} agentName={agents.find((a) => a.id === view?.agent)?.name ?? view?.agent ?? ''} onNotice={setNotice} />
        <ActiveSessions state={state} onSelect={select} />
      </aside>
      {showPalette && <Palette state={state} onPick={({ dir, row }) => (row.key ? select(row.key) : open(dir, row.sessionId))} onClose={() => setShowPalette(false)} />}
      {managing && <SessionSheet key={managing.sessionId} sessionId={managing.sessionId} title={managing.title} pinned={pins.includes(managing.sessionId)} onTogglePin={() => setPins(toggle(managing.sessionId))} onChanged={refreshAll} onClose={() => setManaging(null)} />}
      {showSettings && (
        <Settings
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
          onClose={() => setShowSettings(false)}
        />
      )}
    </div>
  )
}
