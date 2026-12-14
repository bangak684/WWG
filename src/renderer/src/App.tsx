import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react'
import type { ProviderState } from '../../shared/providers'
import { DEFAULT_MODELS } from '../../shared/models'
import { DEFAULT_MULTI, type MultiSettings } from '../../shared/multi'
import type { AgentChoice, LibraryItem, OpenOptions, SessionView } from '../../shared/types'
import { totalOf, type Usage } from '../../shared/usage'
import { ActiveSessions } from './ActiveSessions'
import { Chat, NoticeBar, seedDraft } from './Chat'
import { errorText, showStart, startModel } from './chatLogic'
import { cliChoices, cliValue } from './cli'
import { Home } from './Home'
import { hiddenModels } from './models'
import { Palette } from './Palette'
import { Rail, useModels, type RailMode } from './Rail'
import { Recover } from './Recover'
import { focusRequest, requestCard } from './RequestCard'
import { SessionList } from './SessionList'
import { SessionSheet } from './SessionSheet'
import { Settings, type Section } from './Settings'
import { applyLook, onSystemChange } from './applyLook'
import type { Look } from '../../shared/themes'
import { permissionTarget, repeatedPermissionKey, shortcutOf } from './shortcuts'
import { useStored } from './stored'
import { CHAT_MIN, RAIL_MIN, railVisible, listLimit, revealFolder, addNotice, resultNotice, type Notice, activeSessions, archivePreview, archiveResult, sessionList, forkId, initialState, newSessionTarget, openId, reducer, staleSessions, stepRow, titleOf, visibleRows, workspaceOf, type Found, type Sort } from './store'

function subscribeResize(update: () => void) {
  window.addEventListener('resize', update)
  return () => window.removeEventListener('resize', update)
}

export function App() {
  const [state, dispatch] = useReducer(reducer, initialState)
  const [notices, setNotices] = useState<Notice[]>([])
  const notify = useCallback((item: Notice | null) => setNotices((old) => addNotice(old, item)), [])
  const dismiss = useCallback((item: Notice) => setNotices((old) => old.filter((n) => n !== item)), [])
  const notice = notices[0] && <NoticeBar item={notices[0]} onClose={dismiss} />
  const [agents, setAgents] = useState<AgentChoice[]>([])
  const [providers, setProviders] = useState<ProviderState>({ providers: [], folders: {}, secretsAvailable: false })
  const [settingsAt, setSettingsAt] = useState<Section | 'last' | null>(null) // 설정 화면과 처음 보일 구획
  const [models, setModels] = useState(DEFAULT_MODELS)
  const [savingModels, setSavingModels] = useState(true)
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
  const [picked, setPicked] = useState<string | null>(null)
  const [worktree, setWorktree] = useState(multi.worktree)
  const [savingMulti, setSavingMulti] = useState(true)
  useEffect(() => setPicked(null), [state.selected, multi.worktree])
  useEffect(() => setWorktree(multi.worktree), [multi.worktree])
  useEffect(() => {
    if (picked && !state.workspaces.includes(picked)) setPicked(null)
  }, [picked, state.workspaces])
  const target = newSessionTarget(state, picked, worktree)
  const [findAt, setFindAt] = useState(0) // 대화 안 찾기를 연 때. 0이면 닫힘
  const closeFind = useCallback(() => setFindAt(0), [])
  const latest = useRef(state)
  latest.current = state

  const run = useCallback((work: Promise<unknown>, retry?: () => void) => {
    work.catch((err) => notify({ kind: 'error', text: errorText(err), retry }))
  }, [notify])
  const report = useCallback(function report(work: () => Promise<string | null>) {
    run(work().then((text) => notify(resultNotice(text))), () => report(work))
  }, [run, notify])
  const refreshList = useCallback(function refreshList(dir: string) {
    run(window.wwg.sessions(dir).then((sessions) => dispatch({ type: 'list', dir, sessions })), () => refreshList(dir))
  }, [run])
  const refreshUsage = useCallback(function refreshUsage() {
    run(window.wwg.usage().then((report) => setUsage(totalOf(report))), refreshUsage)
  }, [run])
  const setWorkspaces = useCallback((dirs: string[]) => {
    dispatch({ type: 'workspaces', dirs })
    dirs.forEach(refreshList)
  }, [refreshList])

  useEffect(() => {
    const readWorkspaces = () => {
      window.wwg.workspaces().then(setWorkspaces, (err) => {
        dispatch({ type: 'workspacesFailed' })
        notify({ kind: 'error', text: errorText(err), retry: readWorkspaces })
      })
    }
    readWorkspaces()
    run(window.wwg.agents().then(setAgents))
    run(window.wwg.providers().then(setProviders))
    run(window.wwg.schedules().then((schedules) => dispatch({ type: 'event', event: { type: 'schedules', schedules } })))
    run(window.wwg.library().then(setLibrary))
    run(window.wwg.modelSettings().then(setModels).finally(() => setSavingModels(false)))
    run(window.wwg.multiSettings().then(setMulti).finally(() => setSavingMulti(false)))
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
  }, [run, refreshList, refreshUsage, setWorkspaces, notify])

  // 같은 화면 갱신 안에서 단축키와 클릭이 겹쳐도 한 번만 연다.
  const loading = useRef(new Set<string>())
  const requestOpen = useCallback((id: string, load: () => Promise<SessionView>) => {
    if (loading.current.has(id)) return
    loading.current.add(id)
    dispatch({ type: 'opening', id })
    load().then(
      (view) => dispatch({ type: 'opened', id, view }),
      (err) => dispatch({ type: 'openFailed', id, error: errorText(err) }),
    ).finally(() => loading.current.delete(id))
  }, [])
  const open = useCallback((dir: string, sessionId: string | null, agent?: string, options?: OpenOptions) => {
    requestOpen(openId(dir, sessionId, agent, options), () => window.wwg.open(dir, sessionId, agent, options))
  }, [requestOpen])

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

  const rewind = useCallback((key: string, entryId: string) => report(() => window.wwg.rewindFiles(key, entryId)), [report])
  const fork = useCallback((key: string, entryId: string) => {
    requestOpen(forkId(key, entryId), async () => {
      const { view, text } = await window.wwg.fork(key, entryId)
      seedDraft(view.key, text)
      refreshList(workspaceOf(view))
      return view
    })
  }, [requestOpen, refreshList])

  const pickSession = useCallback(({ dir, row }: Found) => {
    if (row.key) dispatch({ type: 'select', key: row.key })
    else open(dir, row.sessionId)
  }, [open])

  const rows = useMemo(() => sessionList(state, pins, sort), [state.rowVersion, state.lists, state.workspaces, state.opening, state.unread, pins, sort])

  // 단축키. 대화 상자가 떠 있을 때는 받지 않는다
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.defaultPrevented || e.isComposing || document.querySelector('dialog[open]')) return
      if (repeatedPermissionKey(e)) {
        e.preventDefault()
        return
      }
      const shortcut = shortcutOf(e)
      if (!shortcut) return
      const s = latest.current
      const view = s.selected ? s.views[s.selected] : undefined
      if (shortcut.type === 'find') setShowPalette(true)
      else if (shortcut.type === 'settings') setSettingsAt('last')
      else if (shortcut.type === 'rail') toggleRail()
      else if (shortcut.type === 'search') {
        if (!view) return
        setFindAt(Date.now())
      } else if (shortcut.type === 'step') {
        const target = stepRow(visibleRows(rows, closed), s.selected, shortcut.delta)
        if (target) pickSession(target)
      }
      else if (shortcut.type === 'list') {
        if (view) toggleList() // 세션을 고르기 전에는 목록을 접지 않는다
      }
      else if (shortcut.type === 'new') {
        const target = newSessionTarget(s, picked, worktree)
        if (target) open(target.dir, null, undefined, target.options)
      } else if (shortcut.type === 'jump') {
        const target = activeSessions(s)[shortcut.index]
        if (target) dispatch({ type: 'select', key: target.key })
      } else if (shortcut.type === 'interrupt') {
        if (view && (view.state === 'running' || view.state === 'requires_action')) run(window.wwg.interrupt(view.key))
      } else {
        if (!view) return
        const focused = document.activeElement?.closest<HTMLElement>('[data-request]')?.dataset.request
        const request = permissionTarget(view.pending, focused)
        if (!request) {
          if (focused !== undefined) e.preventDefault()
          return
        }
        if (request.focus) focusRequest(request.id)
        else requestCard(request.id)?.querySelector<HTMLButtonElement>(`[data-answer="${shortcut.type}"]`)?.click()
      }
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [run, open, pickSession, toggleRail, toggleList, rows, closed, picked, worktree])

  const view = state.selected ? (state.views[state.selected] ?? null) : null
  const modelState = useModels(railMode === 'summary' || (view?.model && showStart(view)) ? view : null)
  const title = useMemo(() => view ? titleOf(state, view) : '', [state.selected, state.rowVersion, state.lists])
  const clis = useMemo(() => cliChoices(agents, providers.providers), [agents, providers.providers])
  const cli = view && clis.find((c) => c.value === cliValue(view))
  const select = (key: string) => dispatch({ type: 'select', key })
  const listOpen = list || !view // 세션을 고르기 전에는 목록이 있어야 한다
  const railOpen = railVisible(state, rail)
  // 창을 줄여도 사용자가 저장한 목록 폭은 그대로 둔다.
  const limit = useSyncExternalStore(subscribeResize, () => listLimit(window.innerWidth, railOpen ? railMode : null))
  const width = Math.min(listWidth, limit)
  const railWidth = railMode === 'diff' ? 'clamp(380px, 42vw, 760px)' : '300px'
  const refreshAll = () => state.workspaces.forEach(refreshList)

  // Dock 아이콘에 확인할 세션 수를 적는다(승인·질문 대기, 보지 않은 결과)
  const waitingCount = rows.waiting.length
  useEffect(() => {
    window.wwg.setBadge(Math.min(waitingCount, 999)).catch(() => {})
  }, [waitingCount])

  // shortcut: 시도한 기록은 앱을 다시 열 때까지 제외한다, 재시작 뒤에도 실패를 기억해야 하면 저장한다
  const attempted = useRef(new Set<string>())
  const confirmed = useRef<Set<string> | undefined>(undefined)
  useEffect(() => {
    if (multi.archiveDays === null) return
    const ids = staleSessions(latest.current, pins, multi.archiveDays, Date.now(), attempted.current, confirmed.current)
    confirmed.current = undefined
    if (!ids.length) return
    ids.forEach((id) => attempted.current.add(id))
    Promise.allSettled(ids.map((id) => window.wwg.archiveSession(id))).then((results) => {
      const { saved, failed, error } = archiveResult(results)
      if (saved) latest.current.workspaces.forEach(refreshList)
      notify(failed
        ? { kind: 'error', text: `자동 보관 ${saved}개 성공, ${failed}개 실패. ${error}` }
        : { kind: 'success', text: `오래 쓰지 않은 세션 ${saved}개를 보관함으로 옮겼습니다.` })
    })
  }, [state.lists, multi.archiveDays, pins, refreshList, notify])

  // 왼쪽 목록과 설정 화면이 같이 쓴다
  const addWorkspace = () => run(window.wwg.addWorkspace().then(setWorkspaces))
  const removeWorkspace = (dir: string) => run(window.wwg.removeWorkspace(dir).then(setWorkspaces))
  const folderProvider = (dir: string, id: string) => run(window.wwg.setFolderProvider(dir, id).then(setProviders))

  return (
    <div className={listOpen ? 'app' : 'app app-nolist'} style={{ gridTemplateColumns: `${listOpen ? `${width}px ` : ''}minmax(${CHAT_MIN}px, 1fr)${railOpen ? ` minmax(${RAIL_MIN[railMode]}px, ${railWidth})` : ''}` }}>
      <SessionList
        state={state}
        rows={rows}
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
        newSession={{ target, onPick: setPicked, onWorktree: setWorktree }}
        onFind={() => setShowPalette(true)}
        onManage={(sessionId, title) => setManaging({ sessionId, title })}
        pins={pins}
        closed={closed}
        onToggleFolder={(dir) => setClosed(toggle(dir))}
        width={width}
        maxWidth={limit}
        onWidth={setListWidth}
        hidden={!listOpen}
        run={run}
        onSelect={select}
        onAddWorkspace={addWorkspace}
        onRemoveWorkspace={removeWorkspace}
      />
      {!view && <Home notice={!settingsAt && notice} state={state} onOpen={open} options={multi.worktree ? { worktree: true } : undefined} onSelect={select} onAddWorkspace={addWorkspace} />}
      {view && <Chat model={startModel(view, modelState.models)} cli={cli?.label ?? view.agent} notice={!settingsAt && notice} view={view} opening={state.opening} title={title} findAt={findAt} onCloseFind={closeFind} list={listOpen} onToggleList={toggleList} rail={rail} onToggleRail={toggleRail} onRewind={rewind} onFork={fork} />}
      <aside className="rail" aria-label="세션 요약" hidden={!railOpen}>
        <Recover key={view?.key} title="오른쪽 칸을 그리지 못했습니다">
          <Rail view={view} clis={clis} hidden={view ? hiddenModels(models, cliValue(view)) : []} modelState={modelState} mode={railMode} onMode={setRailMode} onResult={report} />
          <ActiveSessions state={state} onSelect={select} />
        </Recover>
      </aside>
      {showPalette && (
        <Palette state={state} onPick={(found) => {
          const next = revealFolder(closed, pins, found)
          if (next !== closed) setClosed(next)
          pickSession(found)
        }} onClose={() => setShowPalette(false)} />
      )}
      {managing && <SessionSheet key={managing.sessionId} sessionId={managing.sessionId} title={managing.title} pinned={pins.includes(managing.sessionId)} onTogglePin={() => setPins(toggle(managing.sessionId))} onChanged={refreshAll} onClose={() => setManaging(null)} />}
      {settingsAt && (
        <Settings
          start={settingsAt === 'last' ? undefined : settingsAt}
          models={{
            clis: agents.length && providers.providers.length ? clis : [],
            settings: models,
            saving: savingModels,
            onChange: (next) => {
              setSavingModels(true)
              run(window.wwg.setModelSettings(next).then(setModels).finally(() => setSavingModels(false)))
            },
          }}
          multi={multi}
          savingMulti={savingMulti}
          archivePreview={(days) => archivePreview(state, pins, days, Date.now(), attempted.current)}
          onMulti={(next, ids) => {
            setSavingMulti(true)
            run(window.wwg.setMultiSettings(next).then((saved) => {
              confirmed.current = ids
              setMulti(saved)
            }).finally(() => setSavingMulti(false)))
          }}
          look={look}
          onLook={changeLook}
          agents={agents}
          onAgents={setAgents}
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
          run={run}
          onClose={() => setSettingsAt(null)}
        />
      )}
    </div>
  )
}
