import { activityChanged, completedGroup, isBusy, sessionActivity, sessionIdentity, waitingTargets, type SessionActivity } from './sessionActivity'
import { applyOps } from '../../shared/entries'
import { isCompactSettings, MAX_IDLE_MINUTES, type CompactSettings } from '../../shared/compaction'
import { errorText } from './chatLogic'
import { chatAgent } from '../../shared/desk'
import { remoteName } from './remoteSessions'
import { CLAUDE } from '../../shared/types'
import type { AgentChoice, FileChange, OpenOptions, Schedule, SessionMeta, SessionState, SessionView, WwgEvent } from '../../shared/types'

export const LIST_MIN = 200
export const CHAT_MIN = 380
export const RAIL_MIN = { summary: 240, diff: 300 }

export function listLimit(width: number, mode: keyof typeof RAIL_MIN | null) {
  return Math.max(LIST_MIN, Math.min(400, width - CHAT_MIN - (mode ? RAIL_MIN[mode] : 0)))
}

export function railVisible(state: AppState, enabled: boolean) {
  const view = state.selected && state.views[state.selected]
  return enabled && (!!view || showActivePanel(activeSessions(state)))
}

export function closedSections(closed: string[], id: string, open: boolean) {
  if (closed.includes(id) !== open) return closed
  return open ? closed.filter((key) => key !== id) : [...closed, id]
}

export function compactChange(current: CompactSettings, field: keyof CompactSettings, text: string | null) {
  const value = text === '' ? null : Number(text)
  const next = { ...current, [field]: value }
  if (text === null || !isCompactSettings(next)) {
    return field === 'idleMinutes' ? `쉰 시간은 1~${MAX_IDLE_MINUTES} 사이의 정수로 입력해 주세요.` : '최대 길이를 다시 골라 주세요.'
  }
  return value === current[field] ? null : next
}

export type CompactState = { settings: CompactSettings | null; pending: CompactSettings | null; saved: boolean; error: string | null }

export function compactResult(state: CompactState, sent: CompactSettings, result: CompactSettings | string): CompactState {
  // 연달아 바꾸면 앞선 성공은 복구할 값으로만 쓰고 안내는 마지막 요청에 맞춘다.
  if (state.pending !== sent) return state.pending && typeof result !== 'string' ? { ...state, settings: result } : state
  return typeof result === 'string'
    ? { ...state, pending: null, saved: false, error: result }
    : { settings: result, pending: null, saved: true, error: null }
}

export function backdropPointer(e: Pick<PointerEvent, 'clientX' | 'clientY' | 'pointerId' | 'button'>, box: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>) {
  const outside = e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom
  return e.button === 0 && outside ? e.pointerId : null
}

export function closesDialog(start: number | null, end: number | null) {
  return start !== null && start === end
}

export function confirmUntil(until: number | null, now: number) {
  return until !== null && now < until ? null : now + 3000
}

export type Notice = { kind: 'error' | 'success' | 'info'; text: string; retry?: () => void }

export function addNotice(current: Notice[], next: Notice | null) {
  return next ? [next, ...current.filter((item) => item.kind !== next.kind)] : current
}

// shortcut: 되돌리기에서 변경 없음은 문구로만 구별된다, 결과 종류가 늘면 메인에서 종류를 함께 받는다
export function resultNotice(text: string | null): Notice | null {
  return text ? { kind: text === '그 뒤로 바뀐 파일이 없습니다.' ? 'info' : 'success', text } : null
}

// unread: 보고 있지 않은 사이에 차례를 마친 세션. 고르면 지운다
export type AppState = { remoteRows?: Found[]; roleOverrides?: Record<string, boolean>; workerParents?: ReadonlyMap<string, string>; rowVersion: number; opening: Record<string, true | string | undefined>; wanted: string | null; workspaceStatus: 'loading' | 'ready' | 'error'; workspaces: string[]; lists: Record<string, SessionMeta[]>; views: Record<string, SessionView>; selected: string | null; unread: Record<string, true>; schedules?: Schedule[] }
export const initialState: AppState = { rowVersion: 0, opening: {}, wanted: null, workspaceStatus: 'loading', workspaces: [], lists: {}, views: {}, selected: null, unread: {} }

const without = (unread: Record<string, true>, key: string | null): Record<string, true> => {
  if (key === null || !unread[key]) return unread
  const { [key]: _read, ...rest } = unread
  return rest
}

export type Action =
  | { type: 'workspaces'; dirs: string[] }
  | { type: 'workspacesFailed' }
  | { type: 'list'; dir: string; sessions: SessionMeta[] }
  | { type: 'opening'; id: string }
  | { type: 'openFailed'; id: string; error: string }
  | { type: 'opened'; view: SessionView; id?: string }
  | { type: 'inspectWorker'; key: string; parent: string }
  | { type: 'select'; key: string | null }
  | { type: 'sentChat'; from: string; key: string }
  | { type: 'event'; event: WwgEvent }

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'workspaces':
      return { ...state, workspaceStatus: 'ready', workspaces: action.dirs }
    case 'workspacesFailed':
      return state.workspaceStatus === 'ready' ? state : { ...state, workspaceStatus: 'error' }
    case 'list':
      return { ...state, lists: { ...state.lists, [action.dir]: action.sessions } }
    case 'opening':
      if (state.opening[action.id] === true) return state
      return { ...state, wanted: action.id, opening: { ...state.opening, [action.id]: true } }
    case 'openFailed':
      return { ...state, wanted: state.wanted === action.id ? null : state.wanted, opening: { ...state.opening, [action.id]: action.error } }
    case 'opened': {
      const { view, id } = action
      const views = state.views[view.key] ? state.views : { ...state.views, [view.key]: view }
      const rowVersion = views === state.views ? state.rowVersion : state.rowVersion + 1
      if (!id) return { ...state, views, rowVersion }
      const { [id]: _done, ...opening } = state.opening
      const next = { ...state, views, opening, rowVersion }
      return state.wanted === id ? reducer(next, { type: 'select', key: view.key }) : next
    }
    case 'sentChat':
      return state.selected === action.from ? { ...state, selected: action.key } : state
    case 'inspectWorker': {
      // 지난 협업의 담당자에게 다시 지시할 때 사용할 연결이다. 원본 세션이나 팀 정보는 바꾸지 않는다.
      const child = state.views[action.key]
      const owner = state.views[action.parent]
      if (!child?.subagent || child.parentKey || !owner || owner.subagent || owner.parentKey ||
          child.dir !== owner.dir || workspaceOf(child) !== workspaceOf(owner) || (child.teamId && child.teamId !== owner.teamId) ||
          state.workerParents?.get(child.key) === owner.key) return state
      const workerParents = new Map(state.workerParents).set(child.key, owner.key)
      return { ...state, workerParents, rowVersion: state.rowVersion + 1 }
    }
    case 'select':
      return { ...state, wanted: null, selected: action.key, unread: without(state.unread, action.key) }
    case 'event': {
      const e = action.event
      if (e.type === 'opened') return reducer(state, e)
      if (e.type === 'schedules') return { ...state, schedules: e.schedules }
      if (e.type === 'gone') {
        const { [e.key]: _gone, ...views } = state.views
        const workerParents = state.workerParents && new Map([...state.workerParents].filter(
          ([key, parent]) => key !== e.key && parent !== e.key))
        return { ...state, views, workerParents, rowVersion: state.rowVersion + 1, selected: state.selected === e.key ? null : state.selected, unread: without(state.unread, e.key) }
      }
      const view = state.views[e.key]
      if (!view) return state
      if (e.type === 'select') return reducer(state, e)
      const next: SessionView =
        e.type === 'patch' ? { ...view, ...e.patch } : e.type === 'ops' ? { ...view, entries: applyOps(view.entries, e.ops) } : { ...view, streamingText: view.streamingText + e.text }
      // 다른 승인이 끝나도 IPC가 다시 복사한 동일 질문에는 기존 입력이 이어져야 한다.
      if (next.pending !== view.pending && view.pending.length && next.pending.length) {
        const previous = new Map(view.pending.map(item => [item.id, item]))
        next.pending = next.pending.map(item => {
          const old = previous.get(item.id)
          return item.kind === 'question' && old?.kind === 'question' &&
            JSON.stringify(item.questions) === JSON.stringify(old.questions) ? old : item
        })
      }
      const views = { ...state.views, [e.key]: next }
      // shortcut: 목록에서 읽는 필드만 비교한다, 행에 새 정보를 표시할 때 비교 대상도 함께 늘린다
      const changed = e.type === 'patch' && (view.sessionId !== next.sessionId || view.agent !== next.agent ||
        view.teamId !== next.teamId || view.title !== next.title || view.state !== next.state || view.pending !== next.pending ||
        view.dir !== next.dir || view.workspace !== next.workspace || view.worktree !== next.worktree || view.subagent !== next.subagent || activityChanged(view, next))
      // 협업은 최종 결과를, 직접 위임과 백그라운드 실행은 그룹의 마지막 종료만 알린다.
      let unread = state.unread
      if (e.type === 'patch' && e.key !== state.selected) {
        const finished = e.patch.teamResult
          ? e.patch.teamResult.status !== 'canceled' && e.key
          : changed && completedGroup(view, next, views, state.workerParents)
        if (finished && finished !== state.selected && !unread[finished]) unread = { ...unread, [finished]: true }
      }
      return { ...state, rowVersion: changed ? state.rowVersion + 1 : state.rowVersion, views, unread }
    }
  }
}

export function openId(dir: string, sessionId: string | null, agent?: string, options?: OpenOptions): string {
  return sessionId === null ? JSON.stringify(['new', dir, agent, !!options?.worktree]) : `session:${sessionId}`
}

export const forkId = (key: string, entryId: string) => JSON.stringify(['fork', key, entryId])

export type Row = { subagent?: boolean; badge?: string; opening?: true | string; key: string | null; sessionId: string | null; agent: string; title: string; state: SessionState; needsAnswer: boolean; unread: boolean; worktree?: string; sessionDir?: string; lastModified?: number }
export type OpenSession = (dir: string, target: Row | string | null, agent?: string, options?: OpenOptions) => void

const rowLocation = (v: SessionMeta | SessionView, workspace: string) => ({
  ...(v.worktree && { worktree: v.worktree.branch }),
  ...(workspace !== v.dir && { sessionDir: v.dir }),
})
export function requestLabel({ state, pending }: SessionView) {
  if (!pending.length) return state === 'requires_action' ? '응답 대기' : null
  if (pending.length > 1) return `응답 ${pending.length}건`
  return pending[0].kind === 'question' ? '질문' : '승인'
}

export function groupRequest(state: AppState, activity: SessionActivity, view: SessionView) {
  if (activity.state(view) !== 'requires_action') return null
  const child = activity.requests.get(view.key)
  if (!child) return requestLabel(view) ?? '하위 응답 대기'
  const count = waitingTargets(view.key, state.views, activity).reduce((n, key) => n + (state.views[key]?.pending.length || 1), 0)
  if (count > 1) return (view.pending.length ? '' : '하위 ') + `응답 ${count}건`
  if (view.pending.length) return requestLabel(view)
  return state.views[child] ? '하위 ' + requestLabel(state.views[child]) : '하위 응답 대기'
}

function toRow(state: AppState, activity: SessionActivity, view: SessionView, title = view.title): Row {
  const unread = state.unread[view.key] === true && !isBusy(activity.state(view))
  const request = groupRequest(state, activity, view)
  const badge = request ?? (unread && view.state === 'error' ? '오류' : undefined)
  return { ...(activity.childKeys.has(view.key) ? { subagent: true } : {}), key: view.key, sessionId: view.sessionId, agent: view.agent, title, state: activity.state(view), needsAnswer: !!request, badge, unread, ...rowLocation(view, workspaceOf(view)) }
}

// 워크트리 세션은 원래 작업공간 아래에 묶는다
export const workspaceOf = (view: SessionView): string => view.workspace ?? view.dir

export function newSessionTarget(state: AppState, picked: string | null, worktree: boolean) {
  const current = state.selected ? state.views[state.selected] : undefined
  const here = current && workspaceOf(current)
  const dir = picked && state.workspaces.includes(picked) ? picked : here && state.workspaces.includes(here) ? here : state.workspaces[0]
  return dir ? { dir, options: worktree ? { worktree: true } : undefined } : null
}

function workspaceViews(state: AppState, children = false, activity = sessionActivity(state)) {
  const groups = new Map<string, SessionView[]>()
  for (const key of activity.rowKeys) {
    if (activity.childKeys.has(key) !== children) continue
    const view = state.views[key]
    if (!view) continue
    const dir = workspaceOf(view)
    const group = groups.get(dir)
    if (group) group.push(view)
    else groups.set(dir, [view])
  }
  return { groups, activity, children }
}

// 아직 목록에 없는 열린 세션(새 세션)을 위에, 목록의 세션을 아래에 둔다
export function rowsFor(state: AppState, dir: string, { groups, activity, children } = workspaceViews(state)): Row[] {
  const list = (state.lists[dir] ?? []).filter(m => activity.childMeta(m) === children)
  const views = groups.get(dir) ?? []
  const opened = new Map<string, SessionView>()
  for (const view of views) {
    if (view.sessionId === null) continue
    opened.set(sessionIdentity(view), view)
  }
  const listed = new Set<string>()
  const rows = list.map((m): Row => {
    const id = sessionIdentity(m)
    const open = opened.get(id)
    if (open) {
      listed.add(id)
      return { ...toRow(state, activity, open, m.title), lastModified: m.lastModified }
    }
    return { ...(children ? { subagent: true } : {}), opening: state.opening[id] ?? state.opening[openId(dir, m.sessionId)],
      key: null, sessionId: m.sessionId, agent: m.agent, title: m.title, state: 'idle', needsAnswer: false,
      unread: false, lastModified: m.lastModified, ...rowLocation(m, dir) }
  })
  if (!views.length) return rows
  const fresh = views.filter(v => v.sessionId === null || !listed.has(sessionIdentity(v))).reverse()
  return fresh.length ? fresh.map(v => toRow(state, activity, v)).concat(rows) : rows
}

export type Found = { dir: string; row: Row }

// 원래 작업 공간과 실제 실행 경로가 다를 수 있다. CLI별 세션 번호는 전역으로 고유하지 않다.
export function rowId(dir: string, row: Row) {
  return row.sessionId === null ? JSON.stringify([dir, row.key])
    : sessionIdentity({ dir: row.sessionDir ?? dir, agent: row.agent, sessionId: row.sessionId })
}
export function matchesRecord({ dir, row }: Found, view: SessionView) {
  return row.sessionId !== null && workspaceOf(view) === dir && view.worktree?.branch === row.worktree &&
    rowId(dir, row) === sessionIdentity(view)
}

// 워크트리가 작업공간으로도 등록되어 있으면 같은 기록이 여러 폴더 목록에 올 수 있다.
// 원본은 한 번만 내고, 해당 원본에 열린 대화가 있으면 그쪽의 요청·활동을 보여 준다.
function projectRows(state: AppState, groups: ReturnType<typeof workspaceViews>): Found[] {
  const records = new Map<string, Found>()
  for (const dir of state.workspaces) for (const row of rowsFor(state, dir, groups)) {
    const id = rowId(dir, row)
    const prior = records.get(id)
    if (!prior || (row.key && (!prior.row.key || rank(row) < rank(prior.row)))) records.set(id, { dir, row })
  }
  return [...records.values()]
}

export function childHistory(state: AppState, activity = sessionActivity(state)): Found[] {
  // 폴더 순서와 상관없이 응답 요청과 최근 작업을 첫 페이지에서 찾을 수 있게 한다.
  const time = ({ row }: Found) => row.lastModified ?? Number.MAX_SAFE_INTEGER
  return projectRows(state, workspaceViews(state, true, activity))
    .sort((a,b) => rank(a.row) - rank(b.row) || time(b) - time(a))
}

export function allRows(state: AppState): Found[] {
  const projects = projectRows(state, workspaceViews(state))
  return state.remoteRows?.length ? [...state.remoteRows, ...projects] : projects
}

// 고정한 세션을 고정한 순서대로. 지웠거나 보관해서 목록에 없는 것은 빠진다
export function pinnedRows(all: Found[], pins: string[]): Found[] {
  if (!pins.length) return []
  const wanted = new Set(pins)
  const byId = new Map<string, Found>()
  for (const item of all) {
    if (item.row.subagent) continue
    const id = item.row.sessionId
    if (id !== null && wanted.has(id) && !byId.has(id)) byId.set(id, item)
    if (byId.size === wanted.size) break
  }
  return [...wanted].flatMap(id => byId.get(id) ?? [])
}

// 목록 맨 위에 모아 보일 세션. waiting: 승인·질문을 기다리거나 보지 않은 결과가 있다. working: 실행 중
export function attention(all: Found[]): { waiting: Found[]; working: Found[] } {
  return { waiting: all.filter((f) => f.row.needsAnswer || f.row.unread), working: all.filter((f) => f.row.state === 'running' && !f.row.needsAnswer) }
}

// 시작 화면에 보일 최근 세션. 모든 폴더에서 최근 순으로
export function recentRows(state: AppState, n: number): Found[] {
  return allRows(state).filter((f) => f.row.lastModified !== undefined).sort((a, b) => b.row.lastModified! - a.row.lastModified!).slice(0, n)
}

export type Sort = 'recent' | 'name' | 'state'
export const SORTS: Array<[Sort, string]> = [['recent', '최근 활동순'], ['name', '이름순'], ['state', '상태순']]
const rank = (r: Row) => (r.needsAnswer ? 0 : r.unread ? 1 : r.state === 'running' ? 2 : 3)
// 최근 활동순은 받은 순서 그대로다. 상태순은 확인할 것, 실행 중, 나머지 차례이고 같은 상태끼리는 최근 순이 남는다(sort는 안정 정렬)
export function sortRows(rows: Row[], sort: Sort): Row[] {
  if (sort === 'recent') return rows
  return [...rows].sort(sort === 'name' ? (a, b) => a.title.localeCompare(b.title, 'ko') : (a, b) => rank(a) - rank(b))
}

export function sessionList(state: AppState, pins: string[], sort: Sort, activity = sessionActivity(state)) {
  const all = projectRows(state, workspaceViews(state, false, activity))
  const pinned = pinnedRows(all, pins)
  const picked = new Set(pinned)
  const byFolder = new Map<string, Row[]>()
  for (const item of all) {
    let rows = byFolder.get(item.dir)
    if (!rows) byFolder.set(item.dir, rows = [])
    // 예전 고정 설정에는 번호만 있다. 실제 고정된 한 행만 프로젝트에서 뺀다.
    if (!picked.has(item)) rows.push(item.row)
  }
  const folders = state.workspaces.map((dir) => {
    const rows = byFolder.get(dir) ?? []
    const empty = state.lists[dir] !== undefined && !byFolder.has(dir)
    return { dir, empty, rows: sortRows(rows, sort), waiting: rows.filter((r) => r.needsAnswer || r.unread).length }
  })
  const remote = sortRows((state.remoteRows ?? []).map((item) => item.row), sort).map((row) => ({ dir: '원격 대화', row }))
  return { folders, remote, pinned, ...attention(remote.length ? [...remote, ...all] : all) }
}

export function rowDetails(row: Row, agents: AgentChoice[], folder?: string) {
  const cli = chatAgent(row.agent) ? remoteName(row.agent) : row.agent === CLAUDE ? folder && 'Claude Code' : agents.find((a) => a.id === row.agent)?.name ?? row.agent
  return [chatAgent(row.agent) ? '' : folder, row.subagent && '하위', cli, row.worktree && '워크트리'].filter(Boolean).join(' · ')
}

// 왼쪽 목록에 보이는 순서로 세션을 옮긴다. 접힌 폴더는 건너뛴다.
export function visibleRows({ pinned, folders, remote }: ReturnType<typeof sessionList>, closed: string[]): Found[] {
  const inFolders = folders.filter(({ dir }) => !closed.includes(dir)).flatMap(({ dir, rows }) => rows.map((row) => ({ dir, row })))
  return [...pinned, ...remote, ...inFolders]
}

// 지금 고른 세션의 다음(delta 1)이나 이전(-1). 끝에서는 반대쪽 끝으로 돈다
export function stepRow(rows: Found[], selected: string | null, delta: 1 | -1): Found | null {
  if (!rows.length) return null
  const at = selected === null ? -1 : rows.findIndex((f) => f.row.key === selected)
  return rows[at === -1 ? (delta === 1 ? 0 : rows.length - 1) : (at + delta + rows.length) % rows.length]
}

const DAY = 86_400_000
export function needsArchiveConfirmation(before: number | null, after: number | null): boolean {
  return after !== null && (before === null || after < before)
}

// 이름 변경·보관·삭제 요청은 세션 번호만 전달한다. 여러 폴더에 보이는 같은 원본은 허용하되
// 실제 경로 또는 하네스가 다른 기록을 이 번호만으로 변경하지 않는다.
export function conflictingSessionIds({ lists, views }: Pick<AppState, 'lists' | 'views'>) {
  const seen = new Map<string, { dir:string; agent:string }>()
  const conflicts = new Set<string>()
  const remember = (item: SessionMeta | SessionView) => {
    if (!item.sessionId) return
    const prior = seen.get(item.sessionId)
    if (!prior) seen.set(item.sessionId, item)
    else if (prior.dir !== item.dir || prior.agent !== item.agent) conflicts.add(item.sessionId)
  }
  for (const rows of Object.values(lists)) rows.forEach(remember)
  Object.values(views).forEach(remember)
  return conflicts
}

export function staleSessions(state: AppState, pins: string[], days: number, now: number, attempted?: ReadonlySet<string>, confirmed?: ReadonlySet<string>): string[] {
  if (state.workspaces.some(dir => !state.lists[dir])) return []
  const excluded = new Set([...conflictingSessionIds(state), ...pins, ...Object.values(state.views).map((view) => view.sessionId)])
  const ids = new Set<string>()
  for (const dir of state.workspaces) {
    for (const meta of state.lists[dir] ?? []) {
      const { sessionId, lastModified } = meta
      if (confirmed && !confirmed.has(sessionId)) continue
      if (excluded.has(sessionId) || attempted?.has(sessionId) || state.opening[sessionIdentity(meta)] === true ||
          state.opening[openId(dir, sessionId)] === true) continue
      if (now - lastModified > days * DAY) ids.add(sessionId)
    }
  }
  return [...ids]
}

export function archivePreview(state: AppState, pins: string[], days: number, now: number, attempted: ReadonlySet<string>) {
  if (state.workspaces.some((dir) => !state.lists[dir])) return null
  const ids = new Set(staleSessions(state, pins, days, now, attempted))
  return state.workspaces.flatMap((dir) => state.lists[dir].filter((m) => ids.delete(m.sessionId)))
}

export function archiveResult(results: PromiseSettledResult<void>[]) {
  const failures = results.filter((r) => r.status === 'rejected')
  return { saved: results.length - failures.length, failed: failures.length, error: failures.length ? errorText(failures[0].reason) : null }
}

const MIN = 60_000
// 마지막 활동이 얼마나 전인지 짧게
export function ago(then: number, now: number): string {
  const min = Math.floor((now - then) / MIN)
  if (min < 1) return '방금'
  if (min < 60) return `${min}분`
  if (min < 60 * 24) return `${Math.floor(min / 60)}시간`
  const days = Math.floor(min / (60 * 24))
  return days < 7 ? `${days}일` : days < 365 ? `${Math.floor(days / 7)}주` : `${Math.floor(days / 365)}년`
}

// 같은 세션은 어디서나 왼쪽 목록에 보이는 제목으로 부른다
export function titleOf(state: AppState, view: SessionView): string {
  return state.lists[workspaceOf(view)]?.find(m =>
    m.sessionId === view.sessionId && m.dir === view.dir && m.agent === view.agent)?.title ?? view.title
}

export function activeSessions(state: AppState, activity = sessionActivity(state)): SessionView[] {
  const active: SessionView[] = []
  for (const key of activity.rowKeys) {
    const view = state.views[key]
    if (view && !activity.childKeys.has(key) && isBusy(activity.state(view))) active.push(activity.project(view))
  }
  return active
}

export function showActivePanel(sessions: SessionView[]): boolean {
  return sessions.length >= 2
}

export function progressLabel(done: number, total: number): string {
  return total === 0 ? '—' : `${done}/${total}`
}

export function goalToggle(expanded: boolean, height: number, visible: number) {
  return expanded ? '접기' : height > visible ? '더 보기' : null
}

export const FILE_PAGE = 50

export function fileRange(range: { query: string; limit: number }, query?: string) {
  return query === undefined ? { ...range, limit: range.limit + FILE_PAGE } : { query, limit: FILE_PAGE }
}

export function filePage(changes: FileChange[], query: string, limit: number) {
  const word = query.trim().toLowerCase()
  const counts = new Map<string, number>()
  const shown: (FileChange & { dir: string; name: string; duplicate: boolean })[] = []
  let remaining = 0
  for (const file of changes) {
    const cut = file.path.replace(/\/$/, '').lastIndexOf('/') + 1
    const name = file.path.slice(cut)
    counts.set(name, (counts.get(name) ?? 0) + 1)
    if (word && !file.path.toLowerCase().includes(word)) continue
    if (shown.length < limit) shown.push({ ...file, dir: file.path.slice(0, cut), name, duplicate: false })
    else remaining++
  }
  for (const file of shown) file.duplicate = counts.get(file.name)! > 1
  return { shown, remaining }
}

export const LIST_PAGE = 20

export function folderLimit(rows: Row[], limit: number, selected: string | null, wanted: string | null, dir = '') {
  const last = rows.findLastIndex((row) => (selected !== null && row.key === selected) ||
    (wanted !== null && row.sessionId !== null && (rowId(dir, row) === wanted || openId(dir, row.sessionId) === wanted)))
  return Math.max(limit, Math.ceil((last + 1) / LIST_PAGE) * LIST_PAGE)
}

export function revealFolder(closed: string[], pinned: Found[], { dir, row }: Found) {
  if (!closed.includes(dir) || pinned.some(item => rowId(item.dir, item.row) === rowId(dir, row))) return closed
  return closed.filter((folder) => folder !== dir)
}
