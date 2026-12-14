import { expect, test } from 'vitest'
import type { SessionMeta, SessionView } from '../../shared/types'
import { forkId, openId, activeSessions, initialState, progressLabel, reducer, rowsFor, showActivePanel, titleOf, type AppState } from './store'

const view = (over: Partial<SessionView> = {}): SessionView => ({
  key: 'k1', sessionId: null, agent: 'claude', dir: '/a', title: '제목', state: 'idle', entries: [], streamingText: '',
  summary: { goal: null, todos: [], todoDone: 0, todoTotal: 0 }, tasks: [], pending: [], git: null, provider: null, model: null, permissionMode: null, contextPercent: null, usage: null, allowRules: [],
  ...over,
})
const meta = (sessionId: string): SessionMeta => ({ sessionId, dir: '/a', title: `목록 ${sessionId}`, lastModified: 0, agent: 'claude' })
const withViews = (...views: SessionView[]): AppState => views.reduce((s, v) => reducer(reducer(s, { type: 'opened', view: v }), { type: 'select', key: v.key }), initialState)

test('patch 이벤트는 얕게 합친다', () => {
  const before = withViews(view({ entries: [{ kind: 'user', id: 'u', text: '안녕' }] }))
  const after = reducer(before, { type: 'event', event: { type: 'patch', key: 'k1', patch: { state: 'running', model: 'm' } } })
  expect(after.views.k1.state).toBe('running')
  expect(after.views.k1.model).toBe('m')
  expect(after.views.k1.entries).toBe(before.views.k1.entries)
  expect(after.views.k1.title).toBe('제목')
})

test('ops 이벤트는 applyOps로 대화에 반영한다', () => {
  const after = reducer(withViews(view()), { type: 'event', event: { type: 'ops', key: 'k1', ops: [{ op: 'add', entry: { kind: 'assistant', id: 'a', text: '네' } }] } })
  expect(after.views.k1.entries).toHaveLength(1)
})

test('delta는 이어 붙고 streamingText 패치가 지운다', () => {
  let s = withViews(view())
  s = reducer(s, { type: 'event', event: { type: 'delta', key: 'k1', text: '안' } })
  s = reducer(s, { type: 'event', event: { type: 'delta', key: 'k1', text: '녕' } })
  expect(s.views.k1.streamingText).toBe('안녕')
  s = reducer(s, { type: 'event', event: { type: 'patch', key: 'k1', patch: { streamingText: '' } } })
  expect(s.views.k1.streamingText).toBe('')
})

test('모르는 키의 이벤트는 무시한다', () => {
  const before = withViews(view())
  expect(reducer(before, { type: 'event', event: { type: 'delta', key: '없음', text: 'x' } })).toBe(before)
  expect(reducer(before, { type: 'event', event: { type: 'patch', key: '없음', patch: { state: 'running' } } })).toBe(before)
})

test('opened는 화면 상태를 등록하고 마지막 열기 요청만 선택한다', () => {
  const before = reducer(withViews(view()), { type: 'opening', id: 'a' })
  const s = reducer(before, { type: 'opened', id: 'a', view: view({ key: 'k2' }) })
  expect(Object.keys(s.views)).toEqual(['k1', 'k2'])
  expect(s.selected).toBe('k2')
  expect(reducer(s, { type: 'select', key: 'k1' }).selected).toBe('k1')
})

test('rowsFor는 열린 새 세션을 위에, 목록 세션을 아래에 둔다', () => {
  let s = withViews(view({ key: 's1', sessionId: 's1', state: 'running' }), view({ key: 'new:1' }), view({ key: 'new:9', dir: '/다른-폴더' }))
  s = reducer(s, { type: 'list', dir: '/a', sessions: [meta('s1'), meta('s2')] })
  const rows = rowsFor(s, '/a')
  expect(rows.map((r) => r.key)).toEqual(['new:1', 's1', null])
  expect(rows.map((r) => r.state)).toEqual(['idle', 'running', 'idle'])
  expect(rows.map((r) => r.title)).toEqual(['제목', '목록 s1', '목록 s2'])
  // 새 세션에 sessionId가 생기고 목록에도 나타나면 한 줄만 나온다
  s = reducer(s, { type: 'event', event: { type: 'patch', key: 'new:1', patch: { sessionId: 's3' } } })
  expect(rowsFor(s, '/a').map((r) => r.key)).toEqual(['new:1', 's1', null])
  s = reducer(s, { type: 'list', dir: '/a', sessions: [meta('s3'), meta('s1'), meta('s2')] })
  expect(rowsFor(s, '/a').map((r) => [r.key, r.sessionId])).toEqual([['new:1', 's3'], ['s1', 's1'], [null, 's2']])
  expect(rowsFor(s, '/목록-없는-폴더')).toEqual([])
})

test('requires_action인 세션은 needsAnswer가 참이다', () => {
  const s = withViews(view({ key: 'k1', state: 'requires_action' }), view({ key: 'k2', state: 'running' }))
  expect(rowsFor(s, '/a').map((r) => [r.key, r.needsAnswer])).toEqual([['k2', false], ['k1', true]])
})

test('활성 세션이 둘 이상일 때만 실행 중인 세션 영역을 보인다', () => {
  expect(showActivePanel(withViews(view({ key: 'k1', state: 'running' })))).toBe(false)
  const two = withViews(view({ key: 'k1', state: 'running' }), view({ key: 'k2', state: 'requires_action' }), view({ key: 'k3', state: 'idle' }), view({ key: 'k4', state: 'error' }))
  expect(showActivePanel(two)).toBe(true)
  expect(activeSessions(two).map((v) => v.key)).toEqual(['k1', 'k2'])
})

test('progressLabel', () => {
  expect(progressLabel(0, 0)).toBe('—')
  expect(progressLabel(3, 5)).toBe('3/5')
})

test('titleOf는 목록에 있는 세션이면 목록의 제목을 쓴다', () => {
  const listed = view({ key: 'new:1', sessionId: 's1', title: '처음 보낸 글' })
  const fresh = view({ key: 'new:2', title: '아직 목록에 없음' })
  const s = reducer(withViews(listed, fresh), { type: 'list', dir: '/a', sessions: [meta('s1')] })
  expect(titleOf(s, listed)).toBe('목록 s1')
  expect(titleOf(s, fresh)).toBe('아직 목록에 없음')
})

test('workspaces는 폴더 목록을 바꾼다', () => {
  expect(reducer(initialState, { type: 'workspaces', dirs: ['/a', '/b'] }).workspaces).toEqual(['/a', '/b'])
})

test('select 이벤트는 그 세션을 고르고, 모르는 세션이면 그대로 둔다', () => {
  const s = withViews(view({ key: 'k1' }), view({ key: 'k2' }))
  expect(s.selected).toBe('k2')
  expect(reducer(s, { type: 'event', event: { type: 'select', key: 'k1' } }).selected).toBe('k1')
  expect(reducer(s, { type: 'event', event: { type: 'select', key: 'nope' } })).toBe(s)
})

test('늦게 열린 세션은 직접 선택이나 알림 선택을 가로채지 않는다', () => {
  const before = reducer(withViews(view(), view({ key: 'k2' })), { type: 'opening', id: 'a' })
  for (const selected of [
    reducer(before, { type: 'select', key: 'k2' }),
    reducer(before, { type: 'event', event: { type: 'select', key: 'k1' } }),
  ]) {
    const s = reducer(selected, { type: 'opened', id: 'a', view: view({ key: 'late' }) })
    expect(s.selected).toBe(selected.selected)
    expect(s.views.late).toBeDefined()
    expect(s.opening).toEqual({})
  }
})

test('새 세션과 갈라내기가 엇갈려도 마지막 요청만 선택하고 예약은 끼어들지 않는다', () => {
  const id = openId('/a', null, 'acp')
  expect(id).not.toBe(openId('/b', null, 'acp'))
  expect(id).not.toBe(openId('/a', null, 'acp', { worktree: true }))
  expect(id).not.toBe(openId('/a', null))
  let s = reducer(withViews(view()), { type: 'opening', id })
  s = reducer(s, { type: 'opening', id: 'fork' })
  s = reducer(s, { type: 'event', event: { type: 'opened', view: view({ key: '예약' }) } })
  const first = { type: 'opened' as const, id, view: view({ key: 'acp' }) }
  const last = { type: 'opened' as const, id: 'fork', view: view({ key: '갈래' }) }
  expect(reducer(s, first).selected).toBe('k1')
  expect(reducer(reducer(s, first), last).selected).toBe('갈래')
  expect(reducer(reducer(s, last), first).selected).toBe('갈래')
  expect(reducer(reducer(s, { type: 'openFailed', id: 'fork', error: '실패' }), first).selected).toBe('k1')
})

test('여는 중인 행은 중복 요청을 막고 실패한 행만 오류를 보인 뒤 다시 시도한다', () => {
  const id = openId('/a', 's1')
  let s = reducer(initialState, { type: 'list', dir: '/a', sessions: [meta('s1'), meta('s2')] })
  s = reducer(s, { type: 'opening', id })
  expect(rowsFor(s, '/a').map((r) => r.opening)).toEqual([true, undefined])
  expect(reducer(s, { type: 'opening', id })).toBe(s)
  s = reducer(s, { type: 'openFailed', id, error: '읽기 실패' })
  expect(rowsFor(s, '/a').map((r) => r.opening)).toEqual(['읽기 실패', undefined])
  s = reducer(s, { type: 'opening', id })
  expect(rowsFor(s, '/a')[0].opening).toBe(true)
  s = reducer(s, { type: 'opened', id, view: view({ sessionId: 's1' }) })
  expect(s.opening).toEqual({})
  expect(s.selected).toBe('k1')
})

test('갈라내기 실패는 원래 세션의 해당 글에서만 다시 시도할 수 있다', () => {
  const id = forkId('k1', '글')
  let s = reducer(withViews(view()), { type: 'opening', id })
  s = reducer(s, { type: 'openFailed', id, error: '저장 전' })
  expect(s.opening[forkId('k1', '글')]).toBe('저장 전')
  expect(s.opening[forkId('k1', '다른 글')]).toBeUndefined()
  expect(s.opening[forkId('k2', '글')]).toBeUndefined()
  expect(reducer(s, { type: 'opening', id }).opening[id]).toBe(true)
})
