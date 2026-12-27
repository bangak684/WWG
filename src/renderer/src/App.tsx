import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react'
import type { ProviderState } from '../../shared/providers'
import { DEFAULT_MODELS } from '../../shared/models'
import { DEFAULT_MULTI, type MultiSettings, type SleepMode } from '../../shared/multi'
import type { AgentChoice, LibraryItem, SessionView, SubagentRun } from '../../shared/types'
import { librarySkills } from '../../shared/skills'
import { totalOf, type Usage } from '../../shared/usage'
import { useAppUpdate } from './AppUpdate'
import { ActiveSessions } from './ActiveSessions'
import { Inbox } from './Inbox'
import { useDraftIssue, useRecoveredCount } from './draftShelf'
import { DESKTOP, chatAgent, type ChatAgent, type Job } from '../../shared/desk'
import { IMAGE } from '../../shared/image-generation'
import { ImageRail, useImageLink } from './ImageChat'
import { RemoteRail } from './RemoteChat'
import { remoteSessions, remoteKey, remoteName, type RemoteActions } from './remoteSessions'
import { useDesk } from './useDesk'
import { batchedReads } from './batchedReads'
import { workerCacheOverflow } from '../../shared/team-activity'
import { Chat, bindDraft, hasComposer, releaseWorkerDraft, recoverDraft, moveDraft, NoticeBar, seedDraft } from './Chat'
import { errorText, startModel } from './chatLogic'
import { cliChoices, cliValue, needsNewSession, switchCli, type CliChoice } from './cli'
import { Batch, type BatchRequest } from './Batch'
import { ChatTasks } from './TaskDesk'
import { Tabs } from './Tabs'
import { agentName, prepareTabs, tabStep } from './workspace'
import { Home } from './Home'
import { hiddenModels } from './models'
import { Palette } from './Palette'
import { Rail, releaseAssignment, useModels, type RailMode } from './Rail'
import { Recover } from './Recover'
import { focusRequest, requestCard } from './RequestCard'
import { SessionList } from './SessionList'
import { LeadBoard, LeadPlans, plansFor, teamMembers, TeamActivities, teamRail } from './LeadBoard'
import { SubagentPanel } from './SubagentPanel'
import { SessionSheet } from './SessionSheet'
import { Settings, type Section } from './Settings'
import { applyLook, onSystemChange } from './applyLook'
import type { Look } from '../../shared/themes'
import { groupPermissionTarget, repeatedPermissionKey, shortcutOf } from './shortcuts'
import { useStored } from './stored'
import { automaticChild, belongsToRun, isBusy, sessionActivity, summaryRuns, viewActivity, waitingTargets } from './sessionActivity'
import { childHistory, CHAT_MIN, RAIL_MIN, railVisible, listLimit, revealFolder, addNotice, resultNotice, type Notice, activeSessions, archivePreview, archiveResult, sessionList, forkId, initialState, newSessionTarget, openId, rowId, matchesRecord, conflictingSessionIds, type OpenSession, reducer, staleSessions, stepRow, titleOf, visibleRows, workspaceOf, type Found, type Sort } from './store'

function subscribeResize(update: () => void) {
  window.addEventListener('resize', update)
  return () => window.removeEventListener('resize', update)
}

async function openRecord(item: Found) {
  if (!item.row.sessionId) throw new Error('이 대화의 기록을 찾을 수 없습니다.')
  const view = await window.wwg.open(item.dir, item.row.sessionId)
  if (!matchesRecord(item, view)) throw new Error('이 기록의 폴더와 CLI에 맞는 대화를 찾을 수 없습니다.')
  return view
}

export function App() {
  const [rawState, dispatch] = useReducer(reducer, initialState)
  const [roleOverrides, setRoles] = useStored<Record<string, boolean>>('wwg.sessionRoles', {})
  const latestRaw = useRef(rawState)
  latestRaw.current = rawState
  const [notices, setNotices] = useState<Notice[]>([])
  const notify = useCallback((item: Notice | null) => setNotices((old) => addNotice(old, item)), [])
  const dismiss = useCallback((item: Notice) => setNotices((old) => old.filter((n) => n !== item)), [])
  const notice = notices[0] && <NoticeBar item={notices[0]} onClose={dismiss} />
  const [agents, setAgents] = useState<AgentChoice[]>([])
  const [providers, setProviders] = useState<ProviderState>({ providers: [], folders: {} })
  const [settingsAt, setSettingsAt] = useState<Section | 'last' | null>(null) // 설정 화면과 처음 보일 구획
  const [models, setModels] = useState(DEFAULT_MODELS)
  const [savingModels, setSavingModels] = useState(true)
  const update = useAppUpdate()
  const [awake, setAwake] = useState<SleepMode>('off')
  const [taskPage, setTaskPage] = useState<'compose' | 'jobs' | 'team' | null>(null)
  useEffect(() => setTaskPage(old => old === 'team' ? null : old), [rawState.selected])
  const [pendingJob, setPendingJob] = useState<{ id: string; from: string }>()
  const deskVisible = !!taskPage || settingsAt === 'desktop'
  const [inbox, setInbox] = useState<boolean | 'history'>(false)
  const [panel, setPanel] = useState<{ parent: string; key: string } | null>(null)
  const subagentKey = panel && panel.parent === rawState.selected ? panel.key : null
  const panelRequest = useRef(0)
  const panelReturn = useRef<HTMLElement | null>(null)
  // 같은 세션으로 돌아와도 화면을 떠나기 전의 열기 요청에 초점을 빼앗기지 않는다.
  useLayoutEffect(() => { panelRequest.current++ }, [rawState.selected])
  const setSubagentKey = useCallback((key: string | null, parent = latestRaw.current.selected) => {
    panelRequest.current++
    if (key && document.activeElement instanceof HTMLElement && !document.activeElement.closest('.subagent-panel')) {
      panelReturn.current = document.activeElement
    }
    if (key && parent) dispatch({ type: 'inspectWorker', key, parent })
    setPanel(key && parent ? { key, parent } : null)
  }, [])
  const closePanel = () => {
    const origin = panelReturn.current
    setSubagentKey(null)
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body || document.querySelector('dialog[open], .subagent-panel')) return
      const target = origin?.isConnected && origin.getClientRects().length && origin !== document.body ? origin
        : document.querySelector<HTMLElement>('.composer textarea')
      target?.focus({ preventScroll: true })
    })
  }
  const { desk, accept } = useDesk(deskVisible || !!(rawState.selected && rawState.views[rawState.selected]?.teamId), notify)
  // 기존 ChatGPT 앱과 이미지 대화의 읽음 표시를 유지한다.
  const [seen, mark] = useStored<Record<string, number>>('wwg.dotSeen', {})
  const remote = useMemo(() => remoteSessions(desk, seen), [desk, seen])
  const unread = useMemo(() => ({ ...rawState.unread, ...remote.unread }), [rawState.unread, remote])
  const state = useMemo(() => ({ ...rawState, roleOverrides, unread, remoteRows: remote.rows,
    views: { ...rawState.views, ...remote.views } }), [rawState, roleOverrides, unread, remote])
  const activity = useMemo(() => sessionActivity(state), [state.rowVersion, state.lists, roleOverrides, remote])
  const selectedRemote = state.selected ? remote.info[state.selected] : undefined
  const [imageLink, checkImage] = useImageLink(selectedRemote?.agent === IMAGE)
  const questions = useMemo(() => desk?.jobs.filter((j) => chatAgent(j.agent) && j.status === 'waiting') ?? [], [desk])
  const unseen = Object.keys(remote.unread).length
  const draftIssue = useDraftIssue()
  useEffect(() => {
    const thread = selectedRemote?.thread
    if (!thread || deskVisible || inbox || settingsAt || !state.selected || !remote.unread[state.selected]) return
    mark((old) => ({ ...old, [thread]: selectedRemote.turns[0].updated }))
  }, [selectedRemote, state.selected, remote, deskVisible, inbox, settingsAt, mark])
  const newChat = useCallback((agent: ChatAgent = DESKTOP) => {
    setTaskPage(null)
    dispatch({ type: 'select', key: remoteKey(agent) })
  }, [])
  const [batch, setBatch] = useState<{ dir: string; first: string; worktree: boolean } | null>(null)
  const [multi, setMulti] = useState<MultiSettings>(DEFAULT_MULTI)
  const [usage, setUsage] = useState<{ today: Usage; month: Usage } | null>(null)
  const [managing, setManaging] = useState<{ sessionId: string; title: string } | null>(null)
  const automatic = useMemo(() => !!managing && automaticChild(rawState, managing.sessionId),
    [managing, rawState.rowVersion, rawState.lists])
  const conflict = useMemo(() => !!managing && conflictingSessionIds(rawState).has(managing.sessionId),
    [managing, rawState.rowVersion, rawState.lists])
  const [library, setLibrary] = useState<LibraryItem[]>([])
  const [showPalette, setShowPalette] = useState(false)
  const [look, setLook] = useState<Look>(window.wwg.look)
  // 화면 배치와 고정한 세션. 다음에 켤 때도 그대로다
  const [compactAt, setCompactAt] = useState<number | null>()
  useEffect(() => {
    if (settingsAt) return
    let live = true
    void window.wwg.compactSettings?.().then((settings) => { if (live) setCompactAt(settings.maxTokens) }, () => {})
    return () => { live = false }
  }, [settingsAt])
  const [rail, setRail] = useStored('wwg.rail', true)
  const [railMode, setRailMode] = useStored<RailMode>('wwg.railMode', 'summary')
  const [list, setList] = useStored('wwg.list', true)
  const [listWidth, setListWidth] = useStored('wwg.listWidth', 240)
  const [pins, setPins] = useStored<string[]>('wwg.pins', [])
  const [closed, setClosed] = useStored<string[]>('wwg.closedFolders', [])
  const [sort, setSort] = useStored<Sort>('wwg.sort', 'recent')
  const [picked, setPicked] = useState<string | null>(null)
  const [preferred, setPreferred] = useStored('wwg.launchAgent', 'codex')
  const launchAgent = chatAgent(preferred) || agents.some((a) => a.id === preferred) ? preferred : agents.find((a) => a.id === 'codex')?.id ?? agents[0]?.id ?? DESKTOP
  const [allTabs, setTabs] = useState<string[]>([])
  const tabs = useMemo(() => allTabs.filter((key) => state.views[key]), [allTabs, state.rowVersion, remote])
  useEffect(() => {
    setTabs((old) => {
      const kept = old.filter((k) => rawState.views[k] || remote.views[k])
      if (state.selected && state.views[state.selected] && !kept.includes(state.selected)) kept.push(state.selected)
      return kept.length === old.length && kept.every((k, i) => k === old[i]) ? old : kept
    })
  }, [state.selected, state.rowVersion, remote])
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
  // 첫 변경에서 500ms 뒤 최신 선택 상태로 판단한다. 연속 협업 중에도 정리가 무한히 밀리지 않는다.
  const protectedWorkers = useRef({ subagentKey, allTabs, pins })
  protectedWorkers.current = { subagentKey, allTabs, pins }
  const prune = useMemo(() => batchedReads<void,void>(500,
    async () => {
      const current = latestRaw.current
      const { subagentKey, allTabs, pins } = protectedWorkers.current
      const keep = new Set([current.selected, subagentKey, ...allTabs, ...pins])
      const keys = workerCacheOverflow(current.views, v => keep.has(v.key) || keep.has(v.sessionId) ||
        hasComposer(v.key) || isBusy(viewActivity(v)))
      if (keys.length) await window.wwg.unloadWorkers(keys)
    },
    () => {},
    (err,retry) => notify({ kind:'error', text:errorText(err), retry }),
  ),[notify])
  useEffect(() => prune.clear,[prune])
  useEffect(() => {
    prune.request()
  }, [rawState.rowVersion, rawState.selected, subagentKey, allTabs, pins, prune])
  const report = useCallback(function report(work: () => Promise<string | null>) {
    run(work().then((text) => notify(resultNotice(text))), () => report(work))
  }, [run, notify])
  // 작업자 여러 명이 함께 끝나면 폴더와 사용량을 한 번씩 읽는다. 본문과 승인 이벤트는 즉시 반영한다.
  const { request: refreshList, clear: clearLists } = useMemo(() => batchedReads(80,
    (dir: string) => window.wwg.sessions(dir),
    (sessions, dir) => dispatch({ type: 'list', dir, sessions }),
    (err, retry) => notify({ kind: 'error', text: errorText(err), retry }),
  ), [notify])
  const usageReads = useMemo(() => batchedReads(100,
    (_key: void) => window.wwg.usage(),
    report => setUsage(totalOf(report)),
    (err, retry) => notify({ kind: 'error', text: errorText(err), retry }),
  ), [notify])
  const refreshUsage = usageReads.request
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
    let current = true
    const unsubscribeAwake = window.wwg.onAwake((mode) => { current = false; setAwake(mode) })
    run(window.wwg.awakeMode().then((mode) => { if (current) setAwake(mode) }))
    run(window.wwg.agents().then(setAgents))
    run(window.wwg.providers().then(setProviders))
    run(window.wwg.schedules().then((schedules) => dispatch({ type: 'event', event: { type: 'schedules', schedules } })))
    run(window.wwg.library().then(setLibrary))
    run(window.wwg.modelSettings().then(setModels).finally(() => setSavingModels(false)))
    run(window.wwg.multiSettings().then(setMulti).finally(() => setSavingMulti(false)))
    refreshUsage()
    const unsubscribe = window.wwg.onEvent((event) => {
      if (event.type === 'gone') {
        releaseAssignment(event.key)
        if (event.unloaded) releaseWorkerDraft(event.key)
      }
      dispatch({ type: 'event', event })
      // 차례가 끝나면 제목과 최근 순서가 바뀌므로 그 폴더의 목록을 다시 읽는다
      // 워크트리를 지워 세션이 빠졌을 때도 다시 읽는다. latest는 아직 이 이벤트 전의 상태다
      const changed = (event.type === 'patch' && event.patch.state === 'idle') || (event.type === 'gone' && !event.unloaded) ? latestRaw.current.views[event.key] : undefined
      const dir = changed ? workspaceOf(changed) : undefined
      if (dir) refreshList(dir)
      if (event.type === 'patch' && event.patch.usage) refreshUsage() // 차례가 끝나 누적 사용량이 바뀌었다
    })
    // 다른 곳(터미널 등)에서 만든 세션을 창으로 돌아올 때 반영한다
    const usageTimer = window.setInterval(refreshUsage, 60_000)
    const onFocus = () => { latest.current.workspaces.forEach(refreshList); refreshUsage() }
    window.addEventListener('focus', onFocus)
    return () => {
      current = false
      window.clearInterval(usageTimer)
      clearLists()
      usageReads.clear()
      unsubscribeAwake()
      unsubscribe()
      window.removeEventListener('focus', onFocus)
    }
  }, [run, refreshList, refreshUsage, clearLists, usageReads, setWorkspaces, notify])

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
  const open = useCallback<OpenSession>((dir, target, agent, options) => {
    if (target !== null && typeof target === 'object') {
      return requestOpen(rowId(dir, target), () => openRecord({ dir, row:target }))
    }
    if (agent && chatAgent(agent)) return newChat(agent)
    requestOpen(openId(dir, target, agent, options), () => window.wwg.open(dir, target, agent, options))
  }, [requestOpen, newChat])

  // 테마를 화면에 올리고, 밝기가 '시스템'이면 macOS의 밝기를 따라간다
  useEffect(() => {
    applyLook(look)
    return onSystemChange(() => applyLook(look))
  }, [look])
  const changeLook = useCallback((next: Look) => {
    setLook(next)
    run(window.wwg.setLook(next))
  }, [run])

  // 집중 모드는 이 창에서만 사용한다. 저장된 패널 상태와 폭은 그대로 둔다.
  const [focused, setFocused] = useState(false)
  const toggleFocus = useCallback(() => setFocused((on) => !on), [])
  const viewport = useSyncExternalStore(subscribeResize, () => window.innerWidth)
  // 담당자 패널과 요약을 함께 열 때도 본문을 읽을 폭을 남긴다.
  const fitsRail = !subagentKey || viewport >= (list ? listWidth : 0) + 560 + 380 + (railMode === 'summary' ? 316 : 380)
  const toggleRail = useCallback(() => {
    if (!fitsRail) setSubagentKey(null)
    if (focused || !fitsRail) { setFocused(false); setRail(true) }
    else setRail((on) => !on)
  }, [focused, fitsRail, setRail, setSubagentKey])
  const toggleList = useCallback(() => {
    if (focused) { setFocused(false); setList(true) }
    else setList((on) => !on)
  }, [focused, setList])
  const toggle = (id: string) => (ids: string[]) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id])

  const rewind = useCallback((key: string, entryId: string) => report(() => window.wwg.rewindFiles(key, entryId)), [report])
  const fork = useCallback((key: string, entryId: string, quote?: string) => {
    requestOpen(forkId(key, entryId), async () => {
      const { view, text } = await window.wwg.fork(key, entryId, quote ? 'aside' : undefined).catch(err => {
        if (quote) notify({ kind: 'error', text: errorText(err) })
        throw err
      })
      seedDraft(view.key, quote ?? text)
      refreshList(workspaceOf(view))
      return view
    })
  }, [requestOpen, refreshList, notify])

  // 패널을 연 대화에서 벗어났거나 다른 담당자를 고른 뒤 도착한 응답은 선택을 바꾸지 않는다.
  const loadPanel = useCallback(async (parent: string, work: Promise<SessionView>, expected?: SubagentRun, jumpToParent = false) => {
    const request = ++panelRequest.current
    const child = await work
    const owner = latestRaw.current.views[parent]
    if (expected && (!owner || !belongsToRun(owner, expected, child))) throw new Error('이 담당자의 폴더와 CLI에 맞는 대화를 찾을 수 없습니다.')
    dispatch({ type: 'opened', view: child })
    if (request !== panelRequest.current || !owner) return
    if (latestRaw.current.selected !== parent) {
      if (!jumpToParent) return
      dispatch({ type: 'select', key: parent })
    }
    setSubagentKey(child.key, parent)
  }, [setSubagentKey])
  const openSubagentView = useCallback((sub: SubagentRun) => {
    const { selected, views } = latestRaw.current
    const parent = selected ? views[selected] : undefined
    if (!parent) return
    const existing = activity.target(parent, sub)
    if (existing) { setSubagentKey(existing); return }
    if (!sub.sessionId) {
      notify({ kind: 'info', text: '담당자 대화를 준비하고 있습니다. 잠시 후 다시 열어 주세요.' })
      return
    }
    run(loadPanel(parent.key, window.wwg.open(workspaceOf(parent), sub.sessionId), sub))
  }, [activity, run, notify, loadPanel, setSubagentKey])
  useEffect(() => {
    if (panel && (!subagentKey || !rawState.views[subagentKey])) setSubagentKey(null)
  }, [panel, subagentKey, rawState.views, setSubagentKey])
  const openedSubagent = subagentKey ? rawState.views[subagentKey] : undefined
  // 위임 도구의 실행은 부모가 소유한다. 기록을 따로 연 패널에는 그 실행의 수치를 연결한다.
  const delegated = openedSubagent?.sessionId && !openedSubagent.turnId && rawState.selected
    ? rawState.views[rawState.selected]?.subagents?.find(r => r.key === 'tool:' + openedSubagent.sessionId &&
        r.agent === openedSubagent.agent && activity.parents.get(openedSubagent.key) === rawState.selected)
    : undefined
  const subagentView = openedSubagent && delegated?.turnLive ? {
    ...openedSubagent, turnLive: delegated.turnLive, turnUsage: delegated.turnUsage, turnUsageInterim: delegated.turnUsageInterim,
  } : openedSubagent
  const skillRefs = useMemo(() => librarySkills(library), [library])

  const pickSession = useCallback(({ dir, row }: Found) => {
    if (row.key) dispatch({ type: 'select', key: row.key })
    else open(dir, row)
  }, [open])

  const rows = useMemo(() => sessionList(state, pins, sort, activity), [activity, state.workspaces, state.opening, state.unread, pins, sort])
  const history = useMemo(() => inbox ? childHistory(state, activity) : [],
    [!!inbox, activity, state.workspaces, state.opening, state.unread])
  const view = state.selected ? (state.views[state.selected] ?? null) : null
  const members = useMemo(() => view
    ? summaryRuns(view, teamMembers(view, desk?.jobs, rawState.views), rawState.views, activity)
    : [], [view, desk?.jobs, rawState.views, activity])
  const showConversation = (v: SessionView) => {
    const parent = activity.parents.get(v.key)
    dispatch({ type: 'select', key: parent ?? v.key })
    if (parent) setSubagentKey(v.key, parent)
  }
  const showWaiting = useCallback((key: string) => {
    const unopened = activity.unopenedRequests.get(key)
    if (unopened?.run.sessionId) {
      const owner = latestRaw.current.views[unopened.parent]
      if (owner) run(loadPanel(owner.key, window.wwg.open(workspaceOf(owner), unopened.run.sessionId), unopened.run, true))
      return
    }
    const target = latest.current.views[key]
    if (!target) return
    const parent = activity.parents.get(key)
    dispatch({ type: 'select', key: parent ?? key })
    setSubagentKey(parent ? key : null, parent)
    const request = target.pending[0]
    if (request) requestAnimationFrame(() => {
      if (latest.current.selected === (parent ?? key) && !document.querySelector('dialog[open]')) focusRequest(request.id, key)
    })
  }, [activity, loadPanel, run, setSubagentKey])

  // 단축키. 대화 상자가 떠 있을 때는 받지 않는다
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.defaultPrevented || e.isComposing || e.keyCode === 229 || document.querySelector('dialog[open]')) return
      if (repeatedPermissionKey(e)) {
        e.preventDefault()
        return
      }
      if (!e.shiftKey && !e.altKey && !e.ctrlKey && e.code === 'KeyI') { e.preventDefault(); setInbox(true); return }
      const shortcut = shortcutOf(e)
      if (!shortcut) return
      const s = latest.current
      const inPanel = document.activeElement?.closest<HTMLElement>('.subagent-panel')?.dataset.panelKey
      const view = s.selected ? s.views[s.selected] : undefined
      if (shortcut.type === 'home') dispatch({ type: 'select', key: null })
      else if (shortcut.type === 'tab') {
        const key = tabStep(tabs, s.selected, shortcut.delta)
        if (key && s.views[key]) dispatch({ type: 'select', key })
      } else if (shortcut.type === 'nextWaiting') {
        const keys = rows.waiting.flatMap(({ row }) => row.key ? waitingTargets(row.key, s.views, activity) : [])
        const key = tabStep(keys, subagentKey ?? s.selected, 1)
        if (key) showWaiting(key)
        else if (questions.length || Object.values(latestRaw.current.views).some(v => v.pending.length)) setInbox(true)
        else notify({ kind: 'info', text: '확인이 필요한 세션이 없습니다.' })
      }
      else if (shortcut.type === 'find') setShowPalette(true)
      else if (shortcut.type === 'settings') setSettingsAt('last')
      else if (shortcut.type === 'focus') {
        if (view) toggleFocus()
      } else if (shortcut.type === 'rail') toggleRail()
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
        if (chatAgent(launchAgent)) newChat(launchAgent)
        else if (target) open(target.dir, null, launchAgent, target.options)
        else newChat()
      } else if (shortcut.type === 'jump') {
        // 키를 누르기 직전에 세션이 정리되었을 수 있어 최신 화면의 순서를 쓴다.
        const target = activeSessions(s)[shortcut.index]
        if (target) dispatch({ type: 'select', key: target.key })
      } else if (shortcut.type === 'interrupt') {
        const target = inPanel ? latestRaw.current.views[inPanel] : view
        // 팀 담당자의 중단은 팀 전체를 취소하므로 패널 안에서는 개별 작업만 중단한다.
        if (target && !(inPanel && target.teamId) && (target.teamId || target.state === 'running' || target.state === 'requires_action')) {
          const job = remote.info[target.key]?.turns[0]
          run(job ? window.wwg.desk({ type: 'cancel', id: job.id }).then(accept) : window.wwg.interrupt(target.key))
        }
      } else {
        if (!view) return
        const focused = document.activeElement?.closest<HTMLElement>('[data-request]')?.dataset
        const child = !view.pending.length && activity.requests.get(view.key)
        if (child && document.activeElement?.matches('.composer textarea')) {
          e.preventDefault()
          showWaiting(child)
          return
        }
        const request = groupPermissionTarget(view, latestRaw.current.views, focused && { key: focused.sessionKey, id: focused.request }, inPanel)
        if (!request) {
          if (focused !== undefined || inPanel) e.preventDefault()
          return
        }
        if (request.focus) focusRequest(request.id, request.key)
        else requestCard(request.id, request.key)?.querySelector<HTMLButtonElement>(`[data-answer="${shortcut.type}"]`)?.click()
      }
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [run, open, pickSession, toggleRail, toggleList, toggleFocus, rows, activity, showWaiting, subagentKey, closed, picked, worktree, tabs, launchAgent, notify, questions, remote, accept])

  const modelState = useModels(!selectedRemote && (railMode === 'summary' || view?.model) ? view : null)
  const chat: RemoteActions | undefined = selectedRemote && view ? {
    info: selectedRemote.agent === IMAGE ? { ...selectedRemote, connected: !!imageLink?.ready } : selectedRemote,
    link: selectedRemote.agent === IMAGE ? imageLink : undefined, open: newChat,
    connect: selectedRemote.agent === IMAGE ? checkImage : () => setSettingsAt('desktop'),
    sent: (result) => {
      accept(result)
      if (selectedRemote.thread) return
      const first = result.jobs[0]
      if (!first?.thread || first.agent !== selectedRemote.agent) return
      const key = remoteKey(selectedRemote.agent, first.thread)
      dispatch({ type: 'sentChat', from: view.key, key })
      setTabs((old) => [...new Set(old.map((k) => k === view.key ? key : k))])
    },
  } : undefined
  const title = useMemo(() => view ? titleOf(state, view) : '', [state.selected, state.rowVersion, state.lists, remote])
  const clis = useMemo(() => cliChoices(agents, providers.providers), [agents, providers.providers])
  const cli = view && clis.find((c) => c.value === cliValue(view))
  const select = (key: string) => dispatch({ type: 'select', key })
  const goOrigin = () => {
    const parent = view?.origin
    if (!view || !parent) return
    const found = rawState.views[parent.key] ?? Object.values(rawState.views).find(v => parent.sessionId && v.sessionId === parent.sessionId)
    if (found) return select(found.key)
    if (parent.sessionId && state.lists[workspaceOf(view)]?.some(row => row.sessionId === parent.sessionId)) return open(workspaceOf(view), parent.sessionId)
    notify({ kind: 'info', text: '원래 대화를 목록에서 찾지 못했습니다. 보관함을 확인해 주세요.' })
  }
  const goJob = (job: Job) => {
    if (!chatAgent(job.agent) && !job.key && !job.sessionId && state.selected) {
      setPendingJob({ id: job.id, from: state.selected })
      return
    }
    setTaskPage(null)
    if (chatAgent(job.agent)) return select(remoteKey(job.agent, job.thread ?? job.id))
    if (job.key && rawState.views[job.key]) showConversation(rawState.views[job.key])
    else if (job.sessionId && job.step && job.role)
      requestOpen(openId(job.dir, job.sessionId), () => window.wwg.openTeamMember(job.id))
    else if (job.sessionId) open(job.dir, job.sessionId)
  }
  useEffect(() => {
    if (!pendingJob) return
    const job = desk?.jobs.find((j) => j.id === pendingJob.id)
    if (taskPage === 'jobs' && state.selected === pendingJob.from && job && job.status !== 'failed' && job.status !== 'canceled') {
      if (!job.key || !rawState.views[job.key]) return
      goJob(job)
    }
    setPendingJob(undefined)
  }, [pendingJob, taskPage, state.selected, desk, rawState.rowVersion])
  const prepare = async (request: BatchRequest) => {
    const { keys, failures } = await prepareTabs(request.agents, async (id) => {
      const next = await window.wwg.open(request.dir, null, id, request.worktree ? { worktree: true } : undefined)
      bindDraft(next)
      dispatch({ type: 'opened', view: next })
      return next.key
    }, seedDraft, request.text)
    const problems = failures.map(({ id, error }) => id + ' · ' + errorText(error)).join(' / ')
    if (!keys.length) throw new Error(problems || '열 수 있는 CLI가 없습니다.')
    setTabs((old) => [...new Set([...old, ...keys])])
    select(keys[0])
    if (problems) notify({ kind: 'error', text: problems })
  }
  const pickCli = async (choice: CliChoice, model: string) => {
    if (!view) return
    if (!needsNewSession(view, choice)) return switchCli(view, choice, model)
    const next = await window.wwg.open(workspaceOf(view), null, choice.agent, view.worktree ? { worktreeOf: view.key } : undefined)
    // 연결과 모델을 적용하는 동안 도착하는 초기화 이벤트도 새 세션에 반영한다.
    dispatch({ type: 'opened', view: next })
    await switchCli(next, choice, model, window.wwg, view.effort)
    bindDraft(next)
    moveDraft(view.key, next.key)
    select(next.key)
  }
  useEffect(() => { if (!view) setFocused(false) }, [view?.key])
  const listOpen = (list && !focused) || !view // 세션을 고르기 전에는 목록이 있어야 한다
  const leadPlans = useMemo(() => plansFor(desk?.jobs ?? [], view ?? null), [desk?.jobs, view?.key, view?.sessionId,view?.dir,view?.workspace,view?.worktree,view?.agent])
  const boardRoot = view?.teamId && desk?.jobs.find(j => j.id === view.teamId && j.key === view.key && j.team?.board)
  const railOpen = !!view && !focused && fitsRail && railVisible(state, rail)
  const railView = useMemo(() => {
    const summary = teamRail(view, desk?.jobs)
    return summary ? { ...summary, subagents: members } : null
  }, [view, desk?.jobs, members])
  const goHome = () => dispatch({ type: 'select', key: null })
  const hideTab = (key: string) => {
    setTabs((old) => old.filter((k) => k !== key))
    if (view?.key === key) dispatch({ type: 'select', key: tabs.length > 1 ? tabStep(tabs, key, -1) : null })
  }
  // 창을 줄여도 사용자가 저장한 목록 폭은 그대로 둔다.
  const shownRail = chat ? 'summary' : railMode
  const limit = listLimit(viewport - (subagentView ? 300 : 0), railOpen ? shownRail : null)
  const width = Math.min(listWidth, limit)
  const railWidth = shownRail === 'diff' ? 'clamp(380px, 42vw, 760px)' : '316px'
  const refreshAll = () => state.workspaces.forEach(refreshList)

  // Dock 아이콘에 확인할 세션 수를 적는다(승인·질문 대기, 보지 않은 결과)
  const queuedCount = useRecoveredCount() + Object.values(rawState.views).reduce((n,v)=>n+(v.outbox?.items.length ?? 0),0)
  const waitingCount = Object.values(rawState.views).reduce((n, v) => n + v.pending.length, questions.length + activity.unopenedRequests.size)
  useEffect(() => {
    window.wwg.setBadge(Math.min(waitingCount + unseen, 999)).catch(() => {})
  }, [waitingCount, unseen])

  // shortcut: 시도한 기록은 앱을 다시 열 때까지 제외한다, 재시작 뒤에도 실패를 기억해야 하면 저장한다
  const attempted = useRef(new Set<string>())
  const confirmed = useRef<Set<string> | undefined>(undefined)
  useEffect(() => {
    if (multi.archiveDays === null || rawState.workspaces.some(dir => !rawState.lists[dir])) return
    const ids = staleSessions(latestRaw.current, pins, multi.archiveDays, Date.now(), attempted.current, confirmed.current)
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
  }, [rawState.workspaces, rawState.lists, multi.archiveDays, pins, refreshList, notify])

  // 왼쪽 목록과 설정 화면이 같이 쓴다
  const addWorkspace = () => run(window.wwg.addWorkspace().then(setWorkspaces))
  const removeWorkspace = (dir: string) => run(window.wwg.removeWorkspace(dir).then(setWorkspaces))
  const folderProvider = (dir: string, id: string) => run(window.wwg.setFolderProvider(dir, id).then(setProviders))

  return (
    <div className={listOpen ? 'app' : 'app app-nolist'} style={{ gridTemplateColumns: `${listOpen ? `${width}px ` : ''}minmax(${CHAT_MIN}px, 1fr)${subagentView ? ' minmax(300px, 380px)' : ''}${railOpen ? ` minmax(${RAIL_MIN[shownRail]}px, ${railWidth})` : ''}` }}>
      <SessionList
        update={update} onShowUpdate={() => setSettingsAt('update')}
        awake={awake}
        state={state}
        rows={rows}
        agents={agents}
        providers={providers}
        onFolderProvider={folderProvider}
        onShowSettings={() => setSettingsAt('last')}
        onShowHarnesses={() => setSettingsAt('providers')}
        onShowUsage={() => setSettingsAt('usage')}
        sort={sort}
        onSort={setSort}
        multi={multi}
        usage={usage}
        onOpen={(dir, id, agent, options) => open(dir, id, id || agent ? agent : launchAgent, options)}
        newSession={{ target, onPick: setPicked, onWorktree: setWorktree }}
        onHome={goHome}
        onInbox={() => setInbox(true)} pendingCount={waitingCount} queuedCount={queuedCount} draftIssue={draftIssue}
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
        onWaiting={key => showWaiting(waitingTargets(key, state.views, activity)[0] ?? key)}
        onAddWorkspace={addWorkspace}
        onRemoveWorkspace={removeWorkspace}
      />
      {!view && <Home notice={!settingsAt && notice} state={state} agents={agents} today={usage?.today} pins={pins}
        agent={launchAgent} onAgent={setPreferred} folder={target?.dir} onPickFolder={setPicked} onWorktree={setWorktree}
        onBatch={() => target && setBatch({ dir: target.dir, first: chatAgent(launchAgent) ? agents[0]?.id ?? '' : launchAgent, worktree })}
        onTools={setSettingsAt} onHistory={() => setInbox('history')} onOpen={open} options={target?.options} onSelect={select} onAddWorkspace={addWorkspace} />}
      {view && <TeamActivities agents={agents} jobs={desk?.jobs} earlier={desk?.earlier} leader={view} views={rawState.views} inspecting={subagentView?.key} open={job => {
        if (job.key && rawState.views[job.key]) setSubagentKey(job.key)
        else if (job.sessionId && job.role) run(loadPanel(view.key, window.wwg.openTeamMember(job.id)))
        else goJob(job)
      }}><LeadPlans.Provider value={leadPlans}><Chat remote={chat} displayState={activity.state(view)} tasks={<ChatTasks openImage={() => newChat(IMAGE)} data={desk} onData={accept} connect={setSettingsAt} sessionKey={view.key}
        page={taskPage} setPage={setTaskPage} folders={state.workspaces} dir={target?.dir} agents={agents}
        first={view.agent} worktree={worktree} views={rawState.views} go={goJob} />} tabs={<Tabs state={state} activity={activity} keys={tabs} onHome={goHome} onSelect={select} onHide={hideTab} />} onDiagnostics={() => setSettingsAt('diagnostics')} model={startModel(view, modelState.models)} cli={chat ? remoteName(chat.info.agent) : cli?.label ?? view.agent} picker={{ clis, onManage: () => setSettingsAt('providers'), onRemote: newChat, settings: models, models: modelState.models, onPick: pickCli }} notice={!settingsAt && notice} view={view} opening={state.opening} title={title} findAt={findAt} onCloseFind={closeFind} list={listOpen} onToggleList={toggleList} rail={railOpen} onToggleRail={toggleRail} focused={focused} onToggleFocus={toggleFocus} onOrigin={goOrigin} onRewind={rewind} onFork={fork} skills={skillRefs} /></LeadPlans.Provider></TeamActivities>}
      {subagentView && (
        <SubagentPanel
          key={subagentView.key}
          view={subagentView}
          meterState={delegated?.state}
          cli={agentName(subagentView.agent, agents)}
          onClose={closePanel}
          onOpenMain={() => { select(subagentView.key); setSubagentKey(null) }}
        />
      )}
      <aside className="rail" aria-label="세션 요약" hidden={!railOpen}>
        <Recover key={view?.key} title="오른쪽 칸을 그리지 못했습니다">
          {boardRoot && !boardRoot.team?.decisionId && desk && <LeadBoard agents={agents} root={boardRoot} jobs={desk.jobs} views={rawState.views} rail open={job => {
            if (job.key && rawState.views[job.key]) setSubagentKey(job.key)
          }} />}
          {chat?.info.agent === IMAGE ? <ImageRail remote={chat} /> : chat ? <RemoteRail remote={chat} /> : <Rail displayState={view ? activity.state(view) : undefined} inspecting={delegated?.key ?? subagentKey} compactAt={compactAt} view={railView} clis={clis} hidden={view ? hiddenModels(models, cliValue(view)) : []} modelState={modelState} mode={railMode} onMode={setRailMode} onResult={report} agents={agents} onOpenSubagent={openSubagentView} onStartSubagent={view ? (agent, title, task) =>
            loadPanel(view.key, window.wwg.openSubagent({ parent: view.key, agent, title, task })) : undefined} />}
          <ActiveSessions activity={activity} state={state} onSelect={select} />
        </Recover>
      </aside>
      {inbox && <Inbox activity={activity} agents={agents} views={rawState.views} select={showConversation} showWaiting={showWaiting} history={history} showHistory={inbox === 'history'}
        manage={(sessionId, title) => setManaging({ sessionId, title })}
        openHistory={async ({ dir, row }, current) => {
          const existing = row.key && rawState.views[row.key]
          if (existing) return showConversation(existing)
          const child = await openRecord({ dir, row })
          if (!current()) return
          dispatch({ type: 'opened', view: child })
          showConversation(child)
        }} questions={questions} close={() => setInbox(false)} restore={async (d, current) => {
        if (d.kind === 'chat' && chatAgent(d.agent)) {
          const key = remoteKey(d.agent, d.session ?? undefined)
          if (!remote.views[key]) throw new Error('기존 대화가 없습니다. 초안을 복사해 새 대화에서 사용하세요.')
          recoverDraft(remote.views[key], d.id)
          select(key)
          return
        }
        const openView = Object.values(rawState.views).find((v) => v.agent === d.agent && v.dir === d.dir &&
          ('session:' + v.key === d.id || (d.session && v.sessionId === d.session)))
        const existing = d.session && Object.entries(rawState.lists).find(([, metas]) =>
          metas.some((m) => m.agent === d.agent && m.dir === d.dir && m.sessionId === d.session))
        if (!openView && (!agents.some((a) => a.id === d.agent) || (d.session ? !existing : !rawState.workspaces.includes(d.dir))))
          throw new Error('기존 세션 또는 폴더를 열 수 없습니다. 초안을 복사해 사용할 수 있습니다.')
        const v = openView ?? await window.wwg.open(existing ? existing[0] : d.dir, d.session, d.agent)
        if (!current()) return
        if (v.dir !== d.dir || v.agent !== d.agent || (d.session && v.sessionId !== d.session))
          throw new Error('초안을 저장한 폴더와 CLI의 대화를 찾을 수 없습니다. 초안은 보존했습니다.')
        recoverDraft(v, d.id)
        if (!openView) dispatch({ type: 'opened', view: v })
        select(v.key)
      }} />}
      {batch && <Batch {...batch} agents={agents} onPrepare={prepare} onClose={() => setBatch(null)} />}
      {showPalette && (
        <Palette state={state} agents={agents} runAction={(action) => {
          if (action === 'inbox') setInbox(true)
          else if (action === 'appChat') newChat(DESKTOP)
          else if (action === 'desk' || action === 'results') {
            if (!view) newChat()
            setTaskPage(action === 'desk' ? 'compose' : 'jobs')
          }
          else if (action === 'history') setInbox('history')
          else if (action === 'home') goHome()
          else setSettingsAt(action)
        }} onPick={(found) => {
          const next = revealFolder(closed, rows.pinned, found)
          if (next !== closed) setClosed(next)
          pickSession(found)
        }} onClose={() => setShowPalette(false)} />
      )}
      {managing && <SessionSheet key={managing.sessionId} sessionId={managing.sessionId} title={managing.title}
        subagent={roleOverrides[managing.sessionId] === true} automatic={automatic} conflict={conflict}
        onRole={(value) => setRoles((old) => ({ ...old, [managing.sessionId]: value }))}
        pinned={pins.includes(managing.sessionId)} onTogglePin={() => setPins(toggle(managing.sessionId))} onChanged={refreshAll} onClose={() => setManaging(null)} />}
      {settingsAt && (
        <Settings key={settingsAt} update={update} desk={desk} onDeskData={accept}
          start={settingsAt === 'last' ? undefined : settingsAt}
          models={{
            clis,
            settings: models,
            saving: savingModels,
            onChange: (next) => {
              setSavingModels(true)
              run(window.wwg.setModelSettings(next).then(setModels).finally(() => setSavingModels(false)))
            },
          }}
          multi={multi}
          savingMulti={savingMulti}
          archivePreview={(days) => archivePreview(rawState, pins, days, Date.now(), attempted.current)}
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
