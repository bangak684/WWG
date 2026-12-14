import { expect, test } from 'vitest'
import type { SessionView } from '../../shared/types'
import { initialState, reducer, rowsFor, titleOf, type AppState } from './store'
import { toRepeat } from './Schedules'

const view = (over: Partial<SessionView>): SessionView => ({
  key: 'k', sessionId: null, agent: 'claude', dir: '/a', title: '새 세션', state: 'idle', entries: [], streamingText: '',
  summary: { goal: null, todos: [], todoDone: 0, todoTotal: 0 }, tasks: [], pending: [], git: null, provider: null, model: null, permissionMode: null, contextPercent: null, usage: null, allowRules: [], ...over,
})
const WT = { path: '/wt/1', branch: 'wwg/1' }

test('예약이 연 세션은 목록에 들어가지만 선택을 바꾸지 않는다', () => {
  const s1 = reducer(initialState, { type: 'opened', view: view({ key: 'mine' }) })
  const s2 = reducer(s1, { type: 'event', event: { type: 'opened', view: view({ key: 'sched' }) } })
  expect(s2.selected).toBe('mine')
  expect(Object.keys(s2.views)).toEqual(['mine', 'sched'])
  // 이미 아는 세션은 덮어쓰지 않는다
  expect(reducer(s2, { type: 'event', event: { type: 'opened', view: view({ key: 'sched', title: '다른' }) } }).views.sched.title).toBe('새 세션')
})

test('사라진 세션은 빼고, 보던 세션이면 선택을 비운다', () => {
  const s = reducer(initialState, { type: 'opened', view: view({ key: 'wt' }) })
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
  let s = [view({ key: 'a', state: 'running' }), view({ key: 'b', state: 'running' })].reduce((st, v) => reducer(st, { type: 'opened', view: v }), initialState)
  expect(s.selected).toBe('b')
  s = patchState(s, 'a', 'idle')
  s = patchState(s, 'b', 'idle') // 보고 있던 세션은 안 읽음이 아니다
  expect(s.unread).toEqual({ a: true })
  expect(rowsFor(s, '/a').map((r) => [r.key, r.unread])).toEqual([['b', false], ['a', true]])
  s = reducer(s, { type: 'select', key: 'a' })
  expect(s.unread).toEqual({})
})

test('오류로 끝나도 안 읽음이고, 쉬던 세션의 다른 패치나 승인 대기는 안 읽음이 아니다', () => {
  let s = [view({ key: 'a', state: 'running' }), view({ key: 'c', state: 'idle' }), view({ key: 'b' })].reduce((st, v) => reducer(st, { type: 'opened', view: v }), initialState)
  s = patchState(s, 'c', 'idle')
  s = patchState(s, 'a', 'requires_action') // 승인 대기는 이미 따로 표시한다
  expect(s.unread).toEqual({})
  s = patchState(s, 'a', 'error')
  expect(s.unread).toEqual({ a: true })
  s = reducer(s, { type: 'event', event: { type: 'gone', key: 'a' } })
  expect(s.unread).toEqual({})
})
