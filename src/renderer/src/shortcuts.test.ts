import { expect, test } from 'vitest'
import type { SessionMeta, SessionView } from '../../shared/types'
import { findSessions, shortcutOf } from './shortcuts'
import { initialState, type AppState } from './store'

const key = (code: string, over: Partial<{ metaKey: boolean; shiftKey: boolean; altKey: boolean; ctrlKey: boolean }> = {}) => ({ code, metaKey: true, shiftKey: false, altKey: false, ctrlKey: false, ...over })

test('⌘ 단축키를 동작으로 바꾼다', () => {
  expect(shortcutOf(key('KeyK'))).toEqual({ type: 'find' })
  expect(shortcutOf(key('KeyN'))).toEqual({ type: 'new' })
  expect(shortcutOf(key('Digit1'))).toEqual({ type: 'jump', index: 0 })
  expect(shortcutOf(key('Digit9'))).toEqual({ type: 'jump', index: 8 })
  expect(shortcutOf(key('Period'))).toEqual({ type: 'interrupt' })
  expect(shortcutOf(key('Comma'))).toEqual({ type: 'settings' })
  expect(shortcutOf(key('KeyB'))).toEqual({ type: 'list' })
  expect(shortcutOf(key('KeyB', { shiftKey: true }))).toEqual({ type: 'rail' })
  expect(shortcutOf(key('Enter'))).toEqual({ type: 'approve' })
  expect(shortcutOf(key('Backspace', { shiftKey: true }))).toEqual({ type: 'deny' })
})

test('⌘ 없이, 또는 다른 보조키와 함께 누르면 단축키가 아니다', () => {
  expect(shortcutOf(key('KeyK', { metaKey: false }))).toBeNull()
  expect(shortcutOf(key('KeyK', { altKey: true }))).toBeNull()
  expect(shortcutOf(key('KeyN', { shiftKey: true }))).toBeNull() // 새 창처럼 읽히는 조합은 비워 둔다
  expect(shortcutOf(key('Backspace'))).toBeNull() // 입력창의 줄 지우기를 막지 않는다
  expect(shortcutOf(key('Digit0'))).toBeNull()
  expect(shortcutOf(key('KeyA'))).toBeNull()
})

const meta = (sessionId: string, dir: string, title: string): SessionMeta => ({ sessionId, dir, title, lastModified: 0, agent: 'claude' })
const view = (k: string, dir: string, title: string): SessionView => ({
  key: k, sessionId: null, agent: 'claude', provider: null, dir, title, state: 'running', entries: [], streamingText: '',
  summary: { goal: null, todos: [], todoDone: 0, todoTotal: 0 }, tasks: [], pending: [], git: null, model: null, permissionMode: null, contextPercent: null, usage: null, allowRules: [],
})
const state: AppState = {
  ...initialState,
  workspaces: ['/w/shop', '/w/blog'],
  lists: { '/w/shop': [meta('s1', '/w/shop', '로그인 화면 고치기'), meta('s2', '/w/shop', 'Fix Checkout bug')], '/w/blog': [meta('s3', '/w/blog', '글 목록 정렬')] },
  views: { k1: view('k1', '/w/blog', '새 세션') },
}
const titles = (q: string) => findSessions(state, q).map((f) => `${f.dir.split('/').at(-1)}: ${f.row.title}`)

test('빈 검색어는 모든 폴더의 세션을 폴더 순서대로 준다', () => {
  expect(titles('')).toEqual(['shop: 로그인 화면 고치기', 'shop: Fix Checkout bug', 'blog: 새 세션', 'blog: 글 목록 정렬'])
})

test('제목과 폴더 이름에서 대소문자 없이, 낱말을 모두 가진 세션을 찾는다', () => {
  expect(titles('checkout')).toEqual(['shop: Fix Checkout bug'])
  expect(titles('blog')).toEqual(['blog: 새 세션', 'blog: 글 목록 정렬'])
  expect(titles('shop 로그인')).toEqual(['shop: 로그인 화면 고치기'])
  expect(titles('없는말')).toEqual([])
})

test('대화 안 찾기와 세션 사이 이동 단축키', () => {
  expect(shortcutOf(key('KeyF'))).toEqual({ type: 'search' })
  expect(shortcutOf(key('ArrowDown', { altKey: true }))).toEqual({ type: 'step', delta: 1 })
  expect(shortcutOf(key('ArrowUp', { altKey: true }))).toEqual({ type: 'step', delta: -1 })
  expect(shortcutOf(key('ArrowDown'))).toBeNull() // 입력창의 ⌘↓는 그대로 둔다
  expect(shortcutOf(key('KeyF', { altKey: true }))).toBeNull()
})
