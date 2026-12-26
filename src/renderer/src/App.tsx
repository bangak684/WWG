import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react'
import type { ProviderState } from '../../shared/providers'
import { DEFAULT_MODELS } from '../../shared/models'
import { DEFAULT_MULTI, type MultiSettings, type SleepMode } from '../../shared/multi'
import type { AgentChoice, LibraryItem, OpenOptions, SessionView, SubagentRun } from '../../shared/types'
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
import { Chat, bindDraft, hasComposer, recoverDraft, moveDraft, NoticeBar, seedDraft } from './Chat'
import { errorText, startModel } from './chatLogic'
import { cliChoices, cliValue, needsNewSession, switchCli, type CliChoice } from './cli'
import { Batch, type BatchRequest } from './Batch'
import { ChatTasks } from './TaskDesk'
import { Tabs } from './Tabs'
import { agentName, prepareTabs, tabStep } from './workspace'
import { Home } from './Home'
import { hiddenModels } from './models'
import { Palette } from './Palette'
import { Rail, useModels, type RailMode } from './Rail'
import { Recover } from './Recover'
import { focusRequest, requestCard } from './RequestCard'
import { SessionList } from './SessionList'
import { LeadBoard, LeadPlans, plansFor, sidebarTeam, TeamActivities, teamRail } from './LeadBoard'
import { SubagentPanel } from './SubagentPanel'
import { SessionSheet } from './SessionSheet'
import { Settings, type Section } from './Settings'
import { applyLook, onSystemChange } from './applyLook'
import type { Look } from '../../shared/themes'
import { groupPermissionTarget, repeatedPermissionKey, shortcutOf } from './shortcuts'
import { useStored } from './stored'
import { sessionRoles, sessionDisplay, CHAT_MIN, RAIL_MIN, railVisible, listLimit, revealFolder, addNotice, resultNotice, type Notice, activeSessions, archivePreview, archiveResult, sessionList, forkId, initialState, newSessionTarget, openId, reducer, staleSessions, stepRow, titleOf, visibleRows, withoutTeamDuplicates, foldChildHistory, workspaceOf, type Found, type Sort } from './store'

function subscribeResize(update: () => void) {
  window.addEventListener('resize', update)
  return () => window.removeEventListener('resize', update)
}

export function App() {
  const [rawState, dispatch] = useReducer(reducer, initialState)
  const [mainOnly, setMainOnly] = useStored('wwg.mainOnly', false)
  const [roleOverrides, setRoles] = useStored<Record<string, boolean>>('wwg.sessionRoles', {})
  const roles = useMemo(() => sessionRoles(rawState.lists, roleOverrides, mainOnly), [rawState.lists, roleOverrides, mainOnly])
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
  const [inbox, setInbox] = useState(false)
  const [subagentKey, setSubagentKey] = useState<string | null>(null) // 오른쪽 패널에 보는 하위 에이전트 세션
  const { desk, accept } = useDesk(deskVisible || !!(rawState.selected && rawState.views[rawState.selected]?.teamId), notify)
  // 기존 ChatGPT 앱과 이미지 대화의 읽음 표시를 유지한다.
  const [seen, mark] = useStored<Record<string, number>>('wwg.dotSeen', {})
  const remote = useMemo(() => remoteSessions(desk, seen), [desk, seen])
  const unread = useMemo(() => ({ ...rawState.unread, ...remote.unread }), [rawState.unread, remote])
  const state = useMemo(() => sessionDisplay({ ...rawState, unread, remoteRows: remote.rows,
    views: { ...rawState.views, ...remote.views } }, roles), [rawState, unread, remote, roles])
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
  const [childFolders, setChildFolders] = useState<string[]>([])
  const [sort, setSort] = useStored<Sort>('wwg.sort', 'recent')
  const [picked, setPicked] = useState<string | null>(null)
  const [preferred, setPreferred] = useStored('wwg.launchAgent', 'codex')
  const launchAgent = chatAgent(preferred) || agents.some((a) => a.id === preferred) ? preferred : agents.find((a) => a.id === 'codex')?.id ?? agents[0]?.id ?? DESKTOP
  const [allTabs, setTabs] = useState<string[]>([])
  const tabs = useMemo(() => allTabs.filter((key) => state.views[key]), [allTabs, state.rowVersion, roles, remote])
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
      const keys = workerCacheOverflow(current.views, v => keep.has(v.key) || keep.has(v.sessionId) || hasComposer(v.key))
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
  const open = useCallback((dir: string, sessionId: string | null, agent?: string, options?: OpenOptions) => {
    if (agent && chatAgent(agent)) return newChat(agent)
    requestOpen(openId(dir, sessionId, agent, options), () => window.wwg.open(dir, sessionId, agent, options))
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
  }, [focused, fitsRail, setRail])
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

  // 사이드바·요약에서 하위 에이전트를 누르면 그 대화를 오른쪽 패널에 연다
  const openSubagentView = useCallback((sub: SubagentRun) => {
    const existing = latestRaw.current.views[sub.key]
    if (existing) { setSubagentKey(existing.key); return }
    const parent = latestRaw.current.selected ? latestRaw.current.views[latestRaw.current.selected] : undefined
    if (!sub.sessionId || !parent) return
    run(window.wwg.open(parent.dir, sub.sessionId).then((view) => {
      dispatch({ type: 'opened', view })
      setSubagentKey(view.key)
    }))
  }, [run])
  const startSubagent = useCallback((parentKey: string, agent: string, title: string, task: string) => {
    run(window.wwg.openSubagent({ parent: parentKey, agent, title, task }).then((view) => {
      dispatch({ type: 'opened', view })
      setSubagentKey(view.key)
    }))
  }, [run])
  useEffect(() => {
    if (subagentKey && !rawState.views[subagentKey]) setSubagentKey(null)
  }, [subagentKey, rawState.views])
  const openedSubagent = subagentKey ? rawState.views[subagentKey] : undefined
  // 위임 도구의 실행은 부모가 소유한다. 기록을 따로 연 패널에는 그 실행의 수치를 연결한다.
  const delegated = openedSubagent?.sessionId && !openedSubagent.turnId && rawState.selected
    ? rawState.views[rawState.selected]?.subagents?.find(r => r.key === 'tool:' + openedSubagent.sessionId)
    : undefined
  const subagentView = openedSubagent && delegated?.turnLive ? {
    ...openedSubagent, turnLive: delegated.turnLive, turnUsage: delegated.turnUsage, turnUsageInterim: delegated.turnUsageInterim,
  } : openedSubagent
  const skillRefs = useMemo(() => librarySkills(library), [library])

  const pickSession = useCallback(({ dir, row }: Found) => {
    if (row.key) dispatch({ type: 'select', key: row.key })
    else open(dir, row.sessionId)
  }, [open])

  const rows = useMemo(() => sessionList(state, pins, sort), [state.rowVersion, state.lists, state.workspaces, state.opening, state.unread, pins, sort])

  const view = state.selected ? (state.views[state.selected] ?? null) : null
  const members = useMemo(() => sidebarTeam(view,desk?.jobs,rawState.views),[view,desk?.jobs,rawState.views])
  const groupedRows = useMemo(() => withoutTeamDuplicates(rows,members),[rows,members])
  const shownRows = useMemo(() => foldChildHistory(groupedRows,state.selected,childFolders),[groupedRows,state.selected,childFolders])

  // 단축키. 대화 상자가 떠 있을 때는 받지 않는다
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.defaultPrevented || e.isComposing || document.querySelector('dialog[open]')) return
      if (repeatedPermissionKey(e)) {
        e.preventDefault()
        return
      }
      if (!e.shiftKey && !e.altKey && !e.ctrlKey && e.code === 'KeyI') { e.preventDefault(); setInbox(true); return }
      const shortcut = shortcutOf(e)
      if (!shortcut) return
      const s = latest.current
      const view = s.selected ? s.views[s.selected] : undefined
      if (shortcut.type === 'home') dispatch({ type: 'select', key: null })
      else if (shortcut.type === 'tab' || shortcut.type === 'nextWaiting') {
        const keys = shortcut.type === 'tab' ? tabs : rows.waiting.flatMap((r) => r.row.key ? [r.row.key] : [])
        const key = tabStep(keys, s.selected, shortcut.type === 'tab' ? shortcut.delta : 1)
        if (key && s.views[key]) dispatch({ type: 'select', key })
        else if (shortcut.type === 'nextWaiting' && (questions.length || Object.values(latestRaw.current.views).some((v) => v.pending.length))) setInbox(true)
        else if (shortcut.type === 'nextWaiting') notify({ kind: 'info', text: '확인이 필요한 세션이 없습니다.' })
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
        const target = stepRow(visibleRows(shownRows, closed), s.selected, shortcut.delta)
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
        const target = activeSessions(s)[shortcut.index]
        if (target) dispatch({ type: 'select', key: target.key })
      } else if (shortcut.type === 'interrupt') {
        if (view && (view.teamId || view.state === 'running' || view.state === 'requires_action')) {
          const job = remote.info[view.key]?.turns[0]
          run(job ? window.wwg.desk({ type: 'cancel', id: job.id }).then(accept) : window.wwg.interrupt(view.key))
        }
      } else {
        if (!view) return
        const focused = document.activeElement?.closest<HTMLElement>('[data-request]')?.dataset
        const request = groupPermissionTarget(view, latestRaw.current.views, focused && { key: focused.sessionKey, id: focused.request })
        if (!request) {
          if (focused !== undefined) e.preventDefault()
          return
        }
        if (request.focus) focusRequest(request.id, request.key)
        else requestCard(request.id, request.key)?.querySelector<HTMLButtonElement>(`[data-answer="${shortcut.type}"]`)?.click()
      }
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [run, open, pickSession, toggleRail, toggleList, toggleFocus, rows, shownRows, closed, picked, worktree, tabs, launchAgent, notify, questions, remote, accept])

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
    if (job.role || job.source === 'desktop') setMainOnly(false)
    if (job.key && rawState.views[job.key]) select(job.key)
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
  const railView = useMemo(() => teamRail(view,desk?.jobs),[view,desk?.jobs])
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
  const waitingCount = Object.values(rawState.views).reduce((n, v) => n + v.pending.length, questions.length)
  useEffect(() => {
    window.wwg.setBadge(Math.min(waitingCount + unseen, 999)).catch(() => {})
  }, [waitingCount, unseen])

  // shortcut: 시도한 기록은 앱을 다시 열 때까지 제외한다, 재시작 뒤에도 실패를 기억해야 하면 저장한다
  const attempted = useRef(new Set<string>())
  const confirmed = useRef<Set<string> | undefined>(undefined)
  useEffect(() => {
    if (multi.archiveDays === null) return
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
  }, [rawState.lists, multi.archiveDays, pins, refreshList, notify])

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
        rows={shownRows}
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
        mainOnly={mainOnly} onMainOnly={setMainOnly}
        onInbox={() => setInbox(true)} pendingCount={waitingCount} queuedCount={queuedCount} draftIssue={draftIssue}
        onFind={() => setShowPalette(true)}
        onManage={(sessionId, title) => setManaging({ sessionId, title })}
        pins={pins}
        closed={closed}
        onToggleFolder={(dir) => setClosed(toggle(dir))}
        onToggleHistory={(dir) => setChildFolders(toggle(dir))}
        width={width}
        maxWidth={limit}
        onWidth={setListWidth}
        hidden={!listOpen}
        run={run}
        onSelect={select}
        onAddWorkspace={addWorkspace}
        onRemoveWorkspace={removeWorkspace}
        subagents={members}
        selectedSubagent={subagentKey}
        onOpenSubagent={openSubagentView}
      />
      {!view && <Home notice={!settingsAt && notice} state={state} agents={agents} today={usage?.today} pins={pins}
        agent={launchAgent} onAgent={setPreferred} folder={target?.dir} onPickFolder={setPicked} onWorktree={setWorktree}
        onBatch={() => target && setBatch({ dir: target.dir, first: chatAgent(launchAgent) ? agents[0]?.id ?? '' : launchAgent, worktree })}
        onTools={setSettingsAt} onOpen={open} options={target?.options} onSelect={select} onAddWorkspace={addWorkspace} />}
      {view && <TeamActivities agents={agents} jobs={desk?.jobs} earlier={desk?.earlier} leader={view} views={rawState.views} inspecting={subagentView?.key} open={job => {
        if (job.key && rawState.views[job.key]) setSubagentKey(job.key)
        else if (job.sessionId && job.role) run(window.wwg.openTeamMember(job.id).then(member => {
          dispatch({ type:'opened',view:member })
          if (latestRaw.current.selected === view.key) setSubagentKey(member.key)
        }))
        else goJob(job)
      }}><LeadPlans.Provider value={leadPlans}><Chat remote={chat} tasks={<ChatTasks openImage={() => newChat(IMAGE)} data={desk} onData={accept} connect={setSettingsAt} sessionKey={view.key}
        mainOnly={mainOnly} page={taskPage} setPage={setTaskPage} folders={state.workspaces} dir={target?.dir} agents={agents}
        first={view.agent} worktree={worktree} views={rawState.views} go={goJob} />} tabs={<Tabs state={state} keys={tabs} onHome={goHome} onSelect={select} onHide={hideTab} />} onDiagnostics={() => setSettingsAt('diagnostics')} model={startModel(view, modelState.models)} cli={chat ? remoteName(chat.info.agent) : cli?.label ?? view.agent} picker={{ clis, onManage: () => setSettingsAt('providers'), onRemote: newChat, settings: models, models: modelState.models, onPick: pickCli }} notice={!settingsAt && notice} view={view} opening={state.opening} title={title} findAt={findAt} onCloseFind={closeFind} list={listOpen} onToggleList={toggleList} rail={railOpen} onToggleRail={toggleRail} focused={focused} onToggleFocus={toggleFocus} onOrigin={goOrigin} onRewind={rewind} onFork={fork} skills={skillRefs} /></LeadPlans.Provider></TeamActivities>}
      {subagentView && (
        <SubagentPanel
          key={subagentView.key}
          view={subagentView}
          meterState={delegated?.state}
          cli={agentName(subagentView.agent, agents)}
          onClose={() => setSubagentKey(null)}
          onOpenMain={() => { if (subagentView.subagent) setMainOnly(false); select(subagentView.key); setSubagentKey(null) }}
        />
      )}
      <aside className="rail" aria-label="세션 요약" hidden={!railOpen}>
        <Recover key={view?.key} title="오른쪽 칸을 그리지 못했습니다">
          {boardRoot && !boardRoot.team?.decisionId && desk && <LeadBoard agents={agents} root={boardRoot} jobs={desk.jobs} views={rawState.views} rail open={job => {
            if (job.key && rawState.views[job.key]) setSubagentKey(job.key)
          }} />}
          {chat?.info.agent === IMAGE ? <ImageRail remote={chat} /> : chat ? <RemoteRail remote={chat} /> : <Rail compactAt={compactAt} view={railView} clis={clis} hidden={view ? hiddenModels(models, cliValue(view)) : []} modelState={modelState} mode={railMode} onMode={setRailMode} onResult={report} agents={agents} onOpenSubagent={openSubagentView} onStartSubagent={(agent, title, task) => { if (view) startSubagent(view.key, agent, title, task) }} />}
          <ActiveSessions state={state} onSelect={select} />
        </Recover>
      </aside>
      {inbox && <Inbox views={rawState.views} select={v => {
        if (roles.child(v.sessionId, v.subagent)) setMainOnly(false)
        select(v.key)
      }} questions={questions} close={() => setInbox(false)} restore={async (d) => {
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
        recoverDraft(v, d.id)
        if (!openView) dispatch({ type: 'opened', view: v })
        if (roles.child(v.sessionId, v.subagent)) setMainOnly(false)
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
          else if (action === 'main') setMainOnly((v) => !v)
          else if (action === 'home') goHome()
          else setSettingsAt(action)
        }} onPick={(found) => {
          const next = revealFolder(closed, pins, found)
          if (next !== closed) setClosed(next)
          pickSession(found)
        }} onClose={() => setShowPalette(false)} />
      )}
      {managing && <SessionSheet key={managing.sessionId} sessionId={managing.sessionId} title={managing.title}
        subagent={roles.child(managing.sessionId)} onRole={(value) => setRoles((old) => ({ ...old, [managing.sessionId]: value }))}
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
