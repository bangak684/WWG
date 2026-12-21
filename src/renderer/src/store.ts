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
export type AppState = { remoteRows?: Found[]; rowVersion: number; opening: Record<string, true | string | undefined>; wanted: string | null; workspaceStatus: 'loading' | 'ready' | 'error'; workspaces: string[]; lists: Record<string, SessionMeta[]>; views: Record<string, SessionView>; selected: string | null; unread: Record<string, true>; schedules?: Schedule[] }
export const initialState: AppState = { rowVersion: 0, opening: {}, wanted: null, workspaceStatus: 'loading', workspaces: [], lists: {}, views: {}, selected: null, unread: {} }

const without = (unread: Record<string, true>, key: string | null): Record<string, true> => {
  if (key === null || !unread[key]) return unread
  const { [key]: _read, ...rest } = unread
  return rest
}
const busy = (s: SessionState) => s === 'running' || s === 'requires_action'

export type Action =
  | { type: 'workspaces'; dirs: string[] }
  | { type: 'workspacesFailed' }
  | { type: 'list'; dir: string; sessions: SessionMeta[] }
  | { type: 'opening'; id: string }
  | { type: 'openFailed'; id: string; error: string }
  | { type: 'opened'; view: SessionView; id?: string }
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
    case 'select':
      return { ...state, wanted: null, selected: action.key, unread: without(state.unread, action.key) }
    case 'event': {
      const e = action.event
      if (e.type === 'opened') return reducer(state, e)
      if (e.type === 'schedules') return { ...state, schedules: e.schedules }
      if (e.type === 'gone') {
        const { [e.key]: _gone, ...views } = state.views
        return { ...state, views, rowVersion: state.rowVersion + 1, selected: state.selected === e.key ? null : state.selected, unread: without(state.unread, e.key) }
      }
      const view = state.views[e.key]
      if (!view) return state
      if (e.type === 'select') return reducer(state, e)
      const next: SessionView =
        e.type === 'patch' ? { ...view, ...e.patch } : e.type === 'ops' ? { ...view, entries: applyOps(view.entries, e.ops) } : { ...view, streamingText: view.streamingText + e.text }
      // 일하던 세션이 보고 있지 않은 사이에 끝났다(승인 대기는 목록에 따로 표시된다)
      const finished = e.type === 'patch' && e.key !== state.selected && (e.patch.teamResult
        ? e.patch.teamResult.status !== 'canceled'
        : !view.teamId && !next.teamId && busy(view.state) && !busy(next.state))
      // shortcut: 목록에서 읽는 필드만 비교한다, 행에 새 정보를 표시할 때 비교 대상도 함께 늘린다
      const changed = e.type === 'patch' && (view.sessionId !== next.sessionId || view.agent !== next.agent ||
        view.teamId !== next.teamId || view.title !== next.title || view.state !== next.state || view.pending !== next.pending ||
        view.dir !== next.dir || view.workspace !== next.workspace || view.worktree !== next.worktree || view.subagent !== next.subagent)
      return { ...state, rowVersion: changed ? state.rowVersion + 1 : state.rowVersion, views: { ...state.views, [e.key]: next }, unread: finished ? { ...state.unread, [e.key]: true } : state.unread }
    }
  }
}

export function openId(dir: string, sessionId: string | null, agent?: string, options?: OpenOptions): string {
  return sessionId === null ? JSON.stringify(['new', dir, agent, !!options?.worktree]) : `session:${sessionId}`
}

export const forkId = (key: string, entryId: string) => JSON.stringify(['fork', key, entryId])

export type Row = { subagent?: boolean; badge?: string; opening?: true | string; key: string | null; sessionId: string | null; agent: string; title: string; state: SessionState; needsAnswer: boolean; unread: boolean; worktree?: string; lastModified?: number }

const withWorktree = (branch: string | undefined) => (branch ? { worktree: branch } : {})
export function requestLabel({ state, pending }: SessionView) {
  if (!pending.length) return state === 'requires_action' ? '응답 대기' : null
  if (pending.length > 1) return `응답 ${pending.length}건`
  return pending[0].kind === 'question' ? '질문' : '승인'
}

function toRow(view: SessionView, unread: boolean, title = view.title): Row {
  const request = requestLabel(view)
  const badge = request ?? (unread && view.state === 'error' ? '오류' : undefined)
  return { ...(view.subagent ? { subagent: true } : {}), key: view.key, sessionId: view.sessionId, agent: view.agent, title, state: view.state, needsAnswer: !!request, badge, unread, ...withWorktree(view.worktree?.branch) }
}

// 워크트리 세션은 원래 작업공간 아래에 묶는다
export const workspaceOf = (view: SessionView): string => view.workspace ?? view.dir

export function newSessionTarget(state: AppState, picked: string | null, worktree: boolean) {
  const current = state.selected ? state.views[state.selected] : undefined
  const here = current && workspaceOf(current)
  const dir = picked && state.workspaces.includes(picked) ? picked : here && state.workspaces.includes(here) ? here : state.workspaces[0]
  return dir ? { dir, options: worktree ? { worktree: true } : undefined } : null
}

function workspaceViews(state: AppState) {
  const groups = new Map<string, SessionView[]>()
  for (const view of Object.values(state.views)) {
    const dir = workspaceOf(view)
    const group = groups.get(dir)
    if (group) group.push(view)
    else groups.set(dir, [view])
  }
  return groups
}

// 아직 목록에 없는 열린 세션(새 세션)을 위에, 목록의 세션을 아래에 둔다
export function rowsFor(state: AppState, dir: string, groups = workspaceViews(state)): Row[] {
  const list = state.lists[dir] ?? []
  const views = groups.get(dir) ?? []
  const opened = new Map<string, SessionView>()
  for (const view of views) {
    if (view.sessionId !== null && !opened.has(view.sessionId)) opened.set(view.sessionId, view)
  }
  const rows = list.map((m): Row => {
    const open = opened.get(m.sessionId)
    return open ? { ...toRow(open, state.unread[open.key] === true, m.title), lastModified: m.lastModified } : { ...(m.subagent ? { subagent: true } : {}), opening: state.opening[openId(dir, m.sessionId)], key: null, sessionId: m.sessionId, agent: m.agent, title: m.title, state: 'idle', needsAnswer: false, unread: false, lastModified: m.lastModified, ...withWorktree(m.worktree?.branch) }
  })
  if (!views.length) return rows
  const listed = new Set(list.map(m => m.sessionId))
  const fresh = views.filter(v => v.sessionId === null || !listed.has(v.sessionId)).reverse()
  return fresh.length ? fresh.map(v => toRow(v, state.unread[v.key] === true)).concat(rows) : rows
}

export type Found = { dir: string; row: Row }
export function allRows(state: AppState): Found[] {
  const groups = workspaceViews(state)
  const all = [...(state.remoteRows ?? [])]
  for (const dir of state.workspaces) {
    for (const row of rowsFor(state, dir, groups)) all.push({ dir, row })
  }
  return all
}

// 고정한 세션을 고정한 순서대로. 지웠거나 보관해서 목록에 없는 것은 빠진다
export function pinnedRows(all: Found[], pins: string[], wanted = new Set(pins)): Found[] {
  if (!pins.length) return []
  const byId = new Map<string, Found>()
  for (const item of all) {
    const id = item.row.sessionId
    if (id !== null && wanted.has(id) && !byId.has(id)) byId.set(id, item)
    if (byId.size === wanted.size) break
  }
  return pins.flatMap(id => byId.get(id) ?? [])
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

export function sessionList(state: AppState, pins: string[], sort: Sort) {
  const all: Found[] = []
  const groups = workspaceViews(state)
  const pinned = new Set(pins)
  const folders = state.workspaces.map((dir) => {
    const rows = rowsFor(state, dir, groups)
    for (const row of rows) all.push({ dir, row })
    const unpinned = pinned.size ? rows.filter((r) => !r.sessionId || !pinned.has(r.sessionId)) : rows
    const empty = state.lists[dir] !== undefined && rows.length === 0
    return { dir, empty, rows: sortRows(unpinned, sort), waiting: unpinned.filter((r) => r.needsAnswer || r.unread).length }
  })
  const remote = sortRows((state.remoteRows ?? []).map((item) => item.row), sort).map((row) => ({ dir: '원격 대화', row }))
  return { folders, remote, pinned: pinnedRows(all, pins, pinned), ...attention(remote.length ? [...remote, ...all] : all) }
}

export function rowDetails(row: Row, agents: AgentChoice[], folder?: string) {
  const cli = chatAgent(row.agent) ? remoteName(row.agent) : row.agent === CLAUDE ? folder && 'Claude Code' : agents.find((a) => a.id === row.agent)?.name ?? row.agent
  return [chatAgent(row.agent) ? '' : folder, row.subagent && '하위', cli, row.worktree && '워크트리'].filter(Boolean).join(' · ')
}

// 현재 리드 아래에서 별도로 보여 주는 담당자는 같은 위치에 중복 표시하지 않는다.
// 고정, 검색과 작업함, 다음 승인 단축키 등은 원래 행을 사용한다.
export function withoutTeamDuplicates(list: ReturnType<typeof sessionList>, members: { key:string }[]) {
  if (!members.length) return list
  const dedicated = new Set(members.map(r => r.key))
  const visible = (r: Row) => !r.key || !dedicated.has(r.key)
  return {
    ...list,
    waiting:list.waiting.filter(f => visible(f.row)), working:list.working.filter(f => visible(f.row)),
    folders:list.folders.map(folder => {
      const rows = folder.rows.filter(visible)
      return rows.length === folder.rows.length ? folder :
        { ...folder, rows, waiting:rows.filter(r => r.needsAnswer || r.unread).length }
    }),
  }
}

// 반복해서 팀을 쓰면 오래된 담당자들이 메인 대화를 밀어낸다. 사용자가 연 세션과
// 확인할 일이 있는 세션은 항상 보이고, 고정·검색·작업함에는 원래 목록을 쓴다.
export function foldChildHistory(list: ReturnType<typeof sessionList>, selected: string | null, expanded: string[]) {
  const folders = list.folders.map(folder => {
    const keep = (r: Row) => !r.subagent || r.state !== 'idle' || r.opening || r.needsAnswer || r.unread || (r.key && r.key === selected)
    const compact = folder.rows.filter(keep)
    const historyCount = folder.rows.length - compact.length
    const historyOpen = expanded.includes(folder.dir)
    return {
      ...folder, historyCount, historyOpen,
      rows:historyOpen || historyCount < 2 ? folder.rows : compact,
    }
  })
  return { ...list, folders }
}

// 왼쪽 목록에 보이는 순서로 세션을 옮긴다. 접힌 폴더와 접어 둔 하위 기록은 건너뛴다.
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

export function staleSessions(state: AppState, pins: string[], days: number, now: number, attempted?: ReadonlySet<string>, confirmed?: ReadonlySet<string>): string[] {
  const excluded = new Set([...pins, ...Object.values(state.views).map((view) => view.sessionId)])
  const ids = new Set<string>()
  for (const dir of state.workspaces) {
    for (const { sessionId, lastModified } of state.lists[dir] ?? []) {
      if (confirmed && !confirmed.has(sessionId)) continue
      if (excluded.has(sessionId) || attempted?.has(sessionId) || state.opening[openId(dir, sessionId)] === true) continue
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
  return state.lists[workspaceOf(view)]?.find((m) => m.sessionId === view.sessionId)?.title ?? view.title
}

export function activeSessions(state: AppState): SessionView[] {
  return Object.values(state.views).filter((v) => busy(v.state))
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

export function folderLimit(rows: Row[], limit: number, selected: string | null, wanted: string | null) {
  const last = rows.findLastIndex((row) => (selected !== null && row.key === selected) ||
    (wanted !== null && row.sessionId !== null && openId('', row.sessionId) === wanted))
  return Math.max(limit, Math.ceil((last + 1) / LIST_PAGE) * LIST_PAGE)
}

export function revealFolder(closed: string[], pins: string[], { dir, row }: Found) {
  if (!closed.includes(dir) || (row.sessionId && pins.includes(row.sessionId))) return closed
  return closed.filter((folder) => folder !== dir)
}

// 분류는 화면에만 적용한다. 보관·삭제·절전 판단과 실제 실행 목록은 원래 상태를 쓴다.
export function sessionRoles(lists: AppState['lists'], overrides: Record<string, boolean>, mainOnly: boolean) {
  const children = new Set(Object.values(lists).flat().filter((m) => m.subagent).map((m) => m.sessionId))
  const child = (id: string | null, tagged = false) => id !== null
    ? Object.hasOwn(overrides, id) ? overrides[id] === true : tagged || children.has(id)
    : tagged
  const visible = Object.fromEntries(Object.entries(lists).map(([dir, metas]) => [dir,
    metas.map((m) => ({ ...m, subagent: child(m.sessionId, m.subagent) })).filter((m) => !mainOnly || !m.subagent)]))
  return { child, mainOnly, visible }
}

export function sessionDisplay(state: AppState, roles: ReturnType<typeof sessionRoles>): AppState {
  const views: AppState['views'] = {}
  for (const [key, view] of Object.entries(state.views)) {
    const subagent = roles.child(view.sessionId, view.subagent)
    if (!roles.mainOnly || !subagent) views[key] = subagent === !!view.subagent ? view : { ...view, subagent }
  }
  return { ...state, lists: roles.visible, views, selected: state.selected && views[state.selected] ? state.selected : null }
}
