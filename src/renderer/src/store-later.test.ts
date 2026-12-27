import { expect, test } from 'vitest'
import type { SessionView } from '../../shared/types'
import { backdropPointer, closesDialog, confirmUntil, listLimit, allRows, sessionList, needsArchiveConfirmation, archivePreview, archiveResult, newSessionTarget, openId, ago, attention, initialState, pinnedRows, recentRows, reducer, rowsFor, sortRows, staleSessions, stepRow, titleOf, visibleRows, type AppState } from './store'
import { toRepeat } from './Schedules'

test('대화 380px과 오른쪽 최소 폭을 남기고 넓은 창에서는 목록을 400px까지 쓴다', () => {
  expect(listLimit(960, 'summary')).toBe(340)
  expect(listLimit(960, 'diff')).toBe(280)
  expect(listLimit(960, null)).toBe(400)
  expect(listLimit(1440, 'diff')).toBe(400)
  expect(listLimit(1440, 'summary')).toBe(400)
})

test('대화 상자 바깥에서 시작하고 끝난 같은 포인터만 닫기에 쓴다', () => {
  const box = { left: 20, top: 10, right: 120, bottom: 60 }
  const at = (clientX: number, clientY: number, pointerId = 1) => backdropPointer({ clientX, clientY, pointerId, button: 0 }, box)
  expect(closesDialog(at(21, 11), at(10, 30))).toBe(false)
  expect(closesDialog(at(10, 30), at(21, 11))).toBe(false)
  expect(closesDialog(at(21, 11), at(21, 11))).toBe(false)
  expect(closesDialog(at(10, 30), at(121, 30, 2))).toBe(false)
  expect(closesDialog(at(10, 30), at(121, 30))).toBe(true)
  expect(at(20, 10)).toBeNull()
  expect(at(120, 60)).toBeNull()
  expect(at(19, 40)).toBe(1)
  expect(at(40, 9)).toBe(1)
  expect(at(40, 61)).toBe(1)
  expect(at(121, 30, 2)).toBe(2)
  expect(backdropPointer({ clientX: 0, clientY: 0, pointerId: 1, button: 2 }, box)).toBeNull()
})

test('삭제는 첫 누름부터 3초 안에 다시 눌러야 하고 만료나 초점 이탈 뒤에는 다시 묻는다', () => {
  const until = confirmUntil(null, 100)
  expect(until).toBe(3100)
  expect(confirmUntil(until, 3099)).toBeNull()
  expect(confirmUntil(until, 3100)).toBe(6100)
  expect(confirmUntil(null, 150)).toBe(3150)
})

const view = (over: Partial<SessionView>): SessionView => ({
  key: 'k', sessionId: null, agent: 'claude', dir: '/a', title: '새 세션', state: 'idle', entries: [], streamingText: '',
  summary: { goal: null, todos: [], todoDone: 0, todoTotal: 0 }, tasks: [], pending: [], git: null, provider: null, model: null, effort: null, effortChoices: [], permissionMode: null, contextPercent: null, usage: null, allowRules: [], ...over,
})
const selectedView = (s: AppState, v: SessionView) => reducer(reducer(s, { type: 'opened', view: v }), { type: 'select', key: v.key })
const WT = { path: '/wt/1', branch: 'wwg/1' }

test('예약이 연 세션은 목록에 들어가지만 선택을 바꾸지 않는다', () => {
  const s1 = selectedView(initialState, view({ key: 'mine' }))
  const s2 = reducer(s1, { type: 'event', event: { type: 'opened', view: view({ key: 'sched' }) } })
  expect(s2.selected).toBe('mine')
  expect(Object.keys(s2.views)).toEqual(['mine', 'sched'])
  // 이미 아는 세션은 덮어쓰지 않는다
  expect(reducer(s2, { type: 'event', event: { type: 'opened', view: view({ key: 'sched', title: '다른' }) } }).views.sched.title).toBe('새 세션')
})

test('사라진 세션은 빼고, 보던 세션이면 선택을 비운다', () => {
  const s = selectedView(initialState, view({ key: 'wt' }))
  const next = reducer(s, { type: 'event', event: { type: 'gone', key: 'wt' } })
  expect(next.views).toEqual({})
  expect(next.selected).toBeNull()
})

test('워크트리 세션은 원래 작업공간 아래에 표시가 붙어 나온다', () => {
  let s = reducer(initialState, { type: 'opened', view: view({ key: 'new:1', dir: '/wt/1', workspace: '/a', worktree: WT }) })
  s = reducer(s, { type: 'list', dir: '/a', sessions: [{ sessionId: 'x', dir: '/wt/2', title: '지난 워크트리', lastModified: 1, agent: 'claude', worktree: { path: '/wt/2', branch: 'wwg/2' } }] })
  expect(rowsFor(s, '/a').map((r) => [r.title, r.worktree])).toEqual([['새 세션', 'wwg/1'], ['지난 워크트리', 'wwg/2']])
  expect(rowsFor(s, '/wt/1')).toEqual([])
  expect(titleOf(s, s.views['new:1'])).toBe('새 세션')
})

test('예약 목록 이벤트', () => {
  expect(reducer(initialState, { type: 'event', event: { type: 'schedules', schedules: [] } }).schedules).toEqual([])
})

test('입력칸을 반복 값으로 바꾼다', () => {
  expect(toRepeat('daily', '09:30', '')).toEqual({ kind: 'daily', time: '09:30' })
  expect(toRepeat('daily', '', '')).toBeNull()
  expect(toRepeat('interval', '', '45')).toEqual({ kind: 'interval', minutes: 45 })
  expect(toRepeat('interval', '', '1.5')).toBeNull()
  expect(toRepeat('once', '2026-12-14T09:00', '')).toEqual({ kind: 'once', at: new Date(2026, 11, 14, 9, 0).getTime() })
  expect(toRepeat('once', '', '')).toBeNull()
})

// 보고 있지 않은 세션이 일을 마치면 목록에 표시가 남는다
const patchState = (s: AppState, key: string, state: SessionView['state']) => reducer(s, { type: 'event', event: { type: 'patch', key, patch: { state } } })

test('보고 있지 않은 세션이 차례를 마치면 안 읽음으로 남고, 고르면 지워진다', () => {
  let s = [view({ key: 'a', state: 'running' }), view({ key: 'b', state: 'running' })].reduce(selectedView, initialState)
  expect(s.selected).toBe('b')
  s = patchState(s, 'a', 'idle')
  s = patchState(s, 'b', 'idle') // 보고 있던 세션은 안 읽음이 아니다
  expect(s.unread).toEqual({ a: true })
  expect(rowsFor(s, '/a').map((r) => [r.key, r.unread])).toEqual([['b', false], ['a', true]])
  s = reducer(s, { type: 'select', key: 'a' })
  expect(s.unread).toEqual({})
})

test('오류로 끝나도 안 읽음이고, 쉬던 세션의 다른 패치나 승인 대기는 안 읽음이 아니다', () => {
  let s = [view({ key: 'a', state: 'running' }), view({ key: 'c', state: 'idle' }), view({ key: 'b' })].reduce(selectedView, initialState)
  s = patchState(s, 'c', 'idle')
  s = patchState(s, 'a', 'requires_action') // 승인 대기는 이미 따로 표시한다
  expect(s.unread).toEqual({})
  s = patchState(s, 'a', 'error')
  expect(s.unread).toEqual({ a: true })
  s = reducer(s, { type: 'event', event: { type: 'gone', key: 'a' } })
  expect(s.unread).toEqual({})
})

test('고정한 세션은 고정한 순서대로 따로 모으고, 없어진 세션은 뺀다', () => {
  const meta = (sessionId: string, dir: string, lastModified: number) => ({ sessionId, dir, title: `제목 ${sessionId}`, lastModified, agent: 'claude' })
  let s: AppState = { ...initialState, workspaces: ['/a', '/b'], lists: { '/a': [meta('a1', '/a', 5), meta('a2', '/a', 3)], '/b': [meta('b1', '/b', 9)] } }
  s = reducer(s, { type: 'opened', view: view({ key: 'new', dir: '/a' }) }) // 기록이 없는 새 세션은 고정할 수 없다
  expect(pinnedRows(allRows(s), ['b1', 'gone', 'a2']).map((f) => [f.dir, f.row.sessionId])).toEqual([['/b', 'b1'], ['/a', 'a2']])
  expect(pinnedRows(allRows(s), [])).toEqual([])
  // 목록의 줄은 마지막 활동 시각을 가진다
  expect(rowsFor(s, '/a').map((r) => r.lastModified)).toEqual([undefined, 5, 3])
})

test('마지막 활동을 짧게 적는다', () => {
  const MIN = 60_000
  expect(ago(1000, 1000 + 20_000)).toBe('방금')
  expect(ago(0, 5 * MIN)).toBe('5분')
  expect(ago(0, 59 * MIN)).toBe('59분')
  expect(ago(0, 3 * 60 * MIN)).toBe('3시간')
  expect(ago(0, 2 * 24 * 60 * MIN)).toBe('2일')
  expect(ago(0, 21 * 24 * 60 * MIN)).toBe('3주')
  expect(ago(0, 400 * 24 * 60 * MIN)).toBe('1년')
  expect(ago(5000, 1000)).toBe('방금') // 시계가 어긋나도 음수를 내지 않는다
})

const meta = (sessionId: string, title: string, lastModified: number) => ({ sessionId, dir: '/a', title, lastModified, agent: 'claude' })
// /a에 지난 세션 셋(다 · 가 · 나, 최근 순)과 그중 '나'를 열어 실행 중인 상태
function busyState(): AppState {
  let s = reducer(initialState, { type: 'workspaces', dirs: ['/a'] })
  s = reducer(s, { type: 'list', dir: '/a', sessions: [meta('s3', '다', 30), meta('s1', '가', 20), meta('s2', '나', 10)] })
  s = reducer(s, { type: 'opened', view: view({ key: 'k2', sessionId: 's2', state: 'running' }) })
  return reducer(s, { type: 'select', key: null })
}

test('목록을 이름순이나 상태순으로 늘어놓고, 최근 활동순은 받은 순서 그대로다', () => {
  const rows = rowsFor(busyState(), '/a')
  expect(sortRows(rows, 'recent').map((r) => r.title)).toEqual(['다', '가', '나'])
  expect(sortRows(rows, 'name').map((r) => r.title)).toEqual(['가', '나', '다'])
  // 실행 중인 것이 위로, 나머지는 최근 순 그대로
  expect(sortRows(rows, 'state').map((r) => r.title)).toEqual(['나', '다', '가'])
  expect(rows.map((r) => r.title)).toEqual(['다', '가', '나']) // 원래 배열은 건드리지 않는다
})

test('확인이 필요한 세션과 작업 중인 세션을 따로 모은다', () => {
  let s = busyState()
  expect(attention(allRows(s)).working.map((f) => f.row.title)).toEqual(['나'])
  expect(attention(allRows(s)).waiting).toEqual([])
  // 승인을 기다리면 "확인 필요"로 옮겨 가고, 보지 않는 사이 끝나도 거기에 남는다
  s = reducer(s, { type: 'event', event: { type: 'patch', key: 'k2', patch: { state: 'requires_action' } } })
  expect(attention(allRows(s))).toMatchObject({ waiting: [{ dir: '/a', row: { title: '나' } }], working: [] })
  s = reducer(s, { type: 'event', event: { type: 'patch', key: 'k2', patch: { state: 'idle' } } })
  expect(attention(allRows(s)).waiting.map((f) => f.row.unread)).toEqual([true])
  expect(attention(allRows(reducer(s, { type: 'select', key: 'k2' })))).toEqual({ waiting: [], working: [] })
})

test('자동 보관할 세션은 오래 쓰지 않았고, 열려 있지 않고, 고정하지 않은 것만이다', () => {
  const DAY = 86_400_000
  let s = reducer(initialState, { type: 'workspaces', dirs: ['/a'] })
  s = reducer(s, { type: 'list', dir: '/a', sessions: [meta('new', '어제', 9 * DAY), meta('old', '오래됨', 1 * DAY), meta('pin', '고정', 1 * DAY), meta('open', '열림', 1 * DAY)] })
  s = reducer(s, { type: 'opened', view: view({ key: 'k', sessionId: 'open' }) })
  expect(staleSessions(s, ['pin'], 7, 10 * DAY)).toEqual(['old'])
  expect(staleSessions(s, [], 30, 10 * DAY)).toEqual([])
})

// 폴더 둘: /a에 가(20)·나(10), /b에 다(30). '나'는 열려 있다
function twoFolders(): AppState {
  let s = reducer(initialState, { type: 'workspaces', dirs: ['/a', '/b'] })
  s = reducer(s, { type: 'list', dir: '/a', sessions: [meta('s1', '가', 20), meta('s2', '나', 10)] })
  s = reducer(s, { type: 'list', dir: '/b', sessions: [{ ...meta('s3', '다', 30), dir: '/b' }] })
  return selectedView(s, view({ key: 'k2', sessionId: 's2' }))
}

test('시작 화면의 최근 세션은 모든 폴더에서 최근 순으로 몇 개만 고른다', () => {
  expect(recentRows(twoFolders(), 2).map((f) => [f.dir, f.row.title])).toEqual([['/b', '다'], ['/a', '가']])
  expect(recentRows(initialState, 5)).toEqual([])
})

test('목록에 보이는 차례는 고정, 폴더 순이고 접은 폴더는 건너뛴다', () => {
  const s = twoFolders()
  expect(visibleRows(sessionList(s, ['s3'], 'recent'), []).map((f) => f.row.title)).toEqual(['다', '가', '나'])
  expect(visibleRows(sessionList(s, [], 'recent'), ['/a']).map((f) => f.row.title)).toEqual(['다'])
  expect(visibleRows(sessionList(s, [], 'name'), []).map((f) => f.row.title)).toEqual(['가', '나', '다'])
})

test('다음·이전 세션으로 옮기고, 끝에서는 반대쪽 끝으로 돈다', () => {
  const s = twoFolders()
  const rows = visibleRows(sessionList(s, [], 'recent'), []) // 가, 나(열림), 다
  expect(stepRow(rows, 'k2', 1)?.row.title).toBe('다')
  expect(stepRow(rows, 'k2', -1)?.row.title).toBe('가')
  expect(stepRow(rows.slice(0, 2), 'k2', 1)?.row.title).toBe('가')
  // 고른 것이 없으면 처음이나 끝에서 시작한다
  expect(stepRow(rows, null, 1)?.row.title).toBe('가')
  expect(stepRow(rows, null, -1)?.row.title).toBe('다')
  expect(stepRow([], null, 1)).toBeNull()
})

test('자동 보관을 켜거나 기간을 줄일 때만 확인한다', () => {
  expect(needsArchiveConfirmation(null, 30)).toBe(true)
  expect(needsArchiveConfirmation(30, 7)).toBe(true)
  expect(needsArchiveConfirmation(7, 7)).toBe(false)
  expect(needsArchiveConfirmation(7, 14)).toBe(false)
  expect(needsArchiveConfirmation(7, null)).toBe(false)
})

test('자동 보관 미리 보기와 실행은 여는 중·열림·고정·이미 시도한 세션을 뺀다', () => {
  const now = 10 * 86_400_000
  let s = twoFolders()
  const attempted = new Set<string>()
  expect(archivePreview({ ...s, lists: {} }, [], 7, now, attempted)).toBeNull()
  expect(archivePreview(s, [], 7, now, attempted)?.map((m) => m.title)).toEqual(['가', '다'])
  s = reducer(s, { type: 'opening', id: openId('/a', 's1') })
  expect(staleSessions(s, ['s3'], 7, now, attempted)).toEqual([])
  attempted.add('s3')
  expect(staleSessions(s, [], 7, now, attempted)).toEqual([])
  expect(archivePreview(s, [], 7, now, attempted)).toEqual([])
})

test('자동 보관은 일부 실패를 따로 세고 전부 실패하면 목록을 다시 읽지 않는다', () => {
  const ok = { status: 'fulfilled' as const, value: undefined }
  const failed = { status: 'rejected' as const, reason: new Error('사용 중') }
  expect(archiveResult([ok, failed])).toEqual({ saved: 1, failed: 1, error: '사용 중' })
  expect(archiveResult([failed])).toMatchObject({ saved: 0, failed: 1 })
  expect(archiveResult([ok])).toMatchObject({ saved: 1, failed: 0 })
})

test('새 세션은 고른 폴더와 워크트리 값을 쓰고 사라진 폴더는 건너뛴다', () => {
  const s = twoFolders()
  expect(newSessionTarget(s, '/b', true)).toEqual({ dir: '/b', options: { worktree: true } })
  expect(newSessionTarget(s, '/없음', false)).toEqual({ dir: '/a', options: undefined })
  expect(newSessionTarget({ ...s, workspaces: ['/b'] }, null, false)?.dir).toBe('/b')
  const wt = view({ key: 'wt', dir: '/wt', workspace: '/b' })
  expect(newSessionTarget({ ...s, views: { wt }, selected: 'wt' }, null, true)?.dir).toBe('/b')
  expect(newSessionTarget(initialState, null, true)).toBeNull()
})

test('같은 기록이 두 폴더에 보여도 보관은 한 번만 하고 다른 폴더에서 열었으면 제외한다', () => {
  const now = 10 * 86_400_000
  const s = twoFolders()
  s.lists['/b'] = [...s.lists['/a']]
  expect(staleSessions(s, [], 7, now)).toEqual(['s1'])
  expect(archivePreview(s, [], 7, now, new Set())?.map((m) => m.sessionId)).toEqual(['s1'])
})

test('다른 폴더나 CLI의 하위 세션이 같은 번호를 쓰면 자동 보관과 미리 보기에서 제외한다', () => {
  const now = 10 * 86_400_000
  const s = twoFolders()
  const partial = { ...s, lists:{ '/a':s.lists['/a'] } }
  expect(staleSessions(partial, [], 7, now)).toEqual([])
  for (const changed of [{ dir:'/b' }, { agent:'another-cli' }]) {
    const other = { ...s.lists['/a'][0], ...changed, subagent:true, lastModified:now }
    const both = { ...s, lists:{ ...s.lists, '/b':[...s.lists['/b'], other] } }
    expect(staleSessions(both, [], 7, now)).toEqual(['s3'])
    expect(archivePreview(both, [], 7, now, new Set())?.map(row=>row.sessionId)).toEqual(['s3'])
  }
})

test('설정 저장 직후에는 확인한 대상 가운데 여전히 보관할 수 있는 기록만 옮긴다', () => {
  const now = 10 * 86_400_000
  const s = twoFolders()
  const confirmed = new Set(['s1', 's2'])
  expect(staleSessions(s, [], 7, now, new Set(), confirmed)).toEqual(['s1'])
  expect(staleSessions(s, ['s1'], 7, now, new Set(), confirmed)).toEqual([])
  expect(staleSessions(s, [], 7, now, new Set(), new Set())).toEqual([])
})
