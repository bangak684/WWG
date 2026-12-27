import { expect, test } from 'vitest'
import type { SessionMeta, SessionView } from '../../shared/types'
import { groupPermissionTarget, rowFocusStep, palettePage, foundId, repeatedPermissionKey, permissionTarget, createSessionSearch, findSessions, shortcutOf } from './shortcuts'
import { initialState, type AppState } from './store'

const key = (code: string, over: Partial<{ metaKey: boolean; shiftKey: boolean; altKey: boolean; ctrlKey: boolean }> = {}) => ({ code, metaKey: true, shiftKey: false, altKey: false, ctrlKey: false, ...over })

test('세션 줄의 ↑↓만 초점을 옮기고 Tab과 보조키·조합 중 입력은 그대로 둔다', () => {
  const down = key('ArrowDown', { metaKey: false })
  expect(rowFocusStep(down)).toBe(1)
  expect(rowFocusStep({ ...down, code: 'ArrowUp' })).toBe(-1)
  expect(rowFocusStep({ ...down, code: 'Tab' })).toBe(0)
  expect(rowFocusStep(key('ArrowUp', { altKey: true }))).toBe(0)
  for (const flag of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey', 'isComposing', 'defaultPrevented']) {
    expect(rowFocusStep({ ...down, [flag]: true })).toBe(0)
  }
})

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

test('집중 모드는 ⌘⇧L로 전환하고 키 반복과 한글 조합 중에는 유지한다', () => {
  const input = key('KeyL', { shiftKey: true })
  expect(shortcutOf(input)).toEqual({ type: 'focus' })
  expect(shortcutOf(key('KeyL'))).toEqual({ type: 'home' })
  for (const flag of ['repeat', 'ctrlKey', 'altKey', 'isComposing', 'defaultPrevented']) {
    expect(shortcutOf({ ...input, [flag]: true })).toBeNull()
  }
})

const meta = (sessionId: string, dir: string, title: string): SessionMeta => ({ sessionId, dir, title, lastModified: 0, agent: 'claude' })
const view = (k: string, dir: string, title: string): SessionView => ({
  key: k, sessionId: null, agent: 'claude', provider: null, dir, title, state: 'running', entries: [], streamingText: '',
  summary: { goal: null, todos: [], todoDone: 0, todoTotal: 0 }, tasks: [], pending: [], git: null, model: null, effort: null, effortChoices: [], permissionMode: null, contextPercent: null, usage: null, allowRules: [],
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

test('연속 검색에서 원격 대화의 제목과 본문을 함께 찾고 로컬 본문은 제외한다', () => {
  const remote = view('chat:one', '원격 대화', '오늘 작업')
  remote.entries = [{ kind: 'user', id: 'u', text: '배포 Deploy'.normalize('NFD') }]
  const search = createSessionSearch({
    ...state,
    remoteRows: [{ dir: remote.dir, row: {
      key: remote.key, agent: remote.agent, title: remote.title, sessionId: null,
      state: remote.state, needsAnswer: false, unread: false,
    } }],
    views: { k1: { ...state.views.k1, entries: remote.entries }, [remote.key]: remote },
  })
  expect(search('오늘 배포').map(f => f.row.key)).toEqual([remote.key])
  expect(search('DEPLOY').map(f => f.row.key)).toEqual([remote.key])
  expect(search('  작업  deploy  '.normalize('NFD'))).toEqual(search('오늘'))
  expect(search('blog 배포')).toEqual([])
  expect(search('')).toHaveLength(5)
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

test('조합 중이거나 반복되거나 이미 처리된 승인·거절 키를 무시한다', () => {
  for (const event of [key('Enter'), key('Backspace', { shiftKey: true })]) {
    expect(shortcutOf({ ...event, isComposing: true })).toBeNull()
    expect(shortcutOf({ ...event, repeat: true })).toBeNull()
    expect(shortcutOf({ ...event, defaultPrevented: true })).toBeNull()
  }
  expect(shortcutOf({ ...key('ArrowDown', { altKey: true }), repeat: true })).toEqual({ type: 'step', delta: 1 })
})

test('질문은 승인하지 않고 권한이 여러 개면 초점이 없을 때 먼저 카드로 이동한다', () => {
  const a = { kind: 'permission' as const, id: 'a', toolName: 'Read', input: {} }
  const b = { ...a, id: 'b' }
  const q = { kind: 'question' as const, id: 'q', questions: [] }
  expect(permissionTarget([q])).toBeNull()
  expect(permissionTarget([q, a])).toEqual({ id: 'q', focus: true })
  expect(permissionTarget([a, b], 'b')).toEqual({ id: 'b', focus: false })
  expect(permissionTarget([a, b])).toEqual({ id: 'a', focus: true })
  expect(permissionTarget([a, b], 'gone')).toEqual({ id: 'a', focus: true })
})

test('길게 누른 권한 키의 기본 동작만 막아 단추 클릭과 글 삭제를 방지한다', () => {
  expect(repeatedPermissionKey({ ...key('Enter'), repeat: true })).toBe(true)
  expect(repeatedPermissionKey({ ...key('Backspace', { shiftKey: true }), repeat: true })).toBe(true)
  expect(repeatedPermissionKey({ ...key('Enter'), repeat: true, isComposing: true })).toBe(false)
  expect(repeatedPermissionKey({ ...key('Backspace'), repeat: true })).toBe(false)
  expect(repeatedPermissionKey({ ...key('Enter', { shiftKey: true }), repeat: true })).toBe(false)
  expect(repeatedPermissionKey(key('Enter'))).toBe(false)
})

test('질문에 초점을 둔 채 다른 권한을 승인하지 않고 혼합 요청은 첫 카드로 이동한다', () => {
  const a = { kind: 'permission' as const, id: 'a', toolName: 'Read', input: {} }
  const q = { kind: 'question' as const, id: 'q', questions: [] }
  expect(permissionTarget([q, a], 'q')).toBeNull()
  expect(permissionTarget([q, a], 'a')).toEqual({ id: 'a', focus: false })
  expect(permissionTarget([a])).toEqual({ id: 'a', focus: false })
  expect(permissionTarget([q, a, { ...a, id: 'b' }])).toEqual({ id: 'q', focus: true })
})

test('세션 찾기는 50개씩 늘리고 순서나 열림 상태가 바뀌어도 선택한 ID를 따라간다', () => {
  const dir = '/w/shop'
  const list = Array.from({ length: 127 }, (_, i) => meta(String(i), dir, String(i)))
  const results = findSessions({ ...state, workspaces: [dir], lists: { [dir]: list } }, '')
  const id = foundId(results[2])
  expect(palettePage(results, 50, null).found).toHaveLength(50)
  expect(palettePage(results, 100, id).found).toHaveLength(100)
  const moved = palettePage([...results].reverse(), 50, id)
  expect(moved.current).toBe(124)
  expect(moved.found).toHaveLength(127)
  expect(foundId({ dir, row: { ...results[2].row, key: '열림' } })).toBe(id)
  expect(palettePage(results.slice(3), 50, id).current).toBe(0)
  expect(palettePage([], 50, id).current).toBe(-1)
})

test('새 세션에 기록 ID가 생겨도 세션 찾기의 선택을 유지한다', () => {
  const results = findSessions(state, '')
  const current = results.findIndex(({ row }) => row.key === 'k1')
  const selected = foundId(results[current])
  results[current].row.sessionId = '저장됨'
  expect(palettePage(results, 50, selected).current).toBe(current)
})

test('같은 작업 번호를 가진 두 하위 세션의 승인을 분리하고 팀 밖 요청에 대한 포커스는 무시한다', () => {
  const leader = { key:'lead', teamId:'group', pending:[] } as unknown as SessionView
  const worker = (key: string, teamId = 'group') => ({ key, teamId, subagent:true, pending:[{ id:'1', kind:'permission', toolName:'Read', input:{} }] } as SessionView)
  const views = { lead:leader, a:worker('a'), b:worker('b'), c:worker('c','another') }
  expect(groupPermissionTarget(leader, views)).toEqual({ key:'a', id:'1', focus:true })
  expect(groupPermissionTarget(leader, views, { key:'b', id:'1' })).toEqual({ key:'b', id:'1', focus:false })
  expect(groupPermissionTarget(leader, views, { key:'c', id:'1' })).toBeNull()
  expect(groupPermissionTarget(views.a, views)).toEqual({ key:'a', id:'1', focus:false })
  expect(groupPermissionTarget(views.a, views, { key:'b', id:'1' })).toBeNull()
})


test('직접 위임 패널에서는 초점을 둔 요청만 승인하고 부모나 다른 담당자에게 전달하지 않는다', () => {
  const permission = { id:'1', kind:'permission' as const, toolName:'Read', input:{} }
  const leader = { key:'lead', pending:[permission] } as SessionView
  const child = { key:'child', parentKey:'lead', pending:[permission] } as SessionView
  const views = { lead:leader, child }
  expect(groupPermissionTarget(leader, views, {key:'child', id:'1'}, 'child')).toEqual({key:'child', id:'1', focus:false})
  expect(groupPermissionTarget(leader, views, {key:'lead', id:'1'}, 'child')).toBeNull()
  expect(groupPermissionTarget(leader, views, undefined, 'child')).toBeNull()
  expect(groupPermissionTarget(leader, views, {key:'child', id:'1'}, 'gone')).toBeNull()
  expect(groupPermissionTarget(leader, views)).toEqual({key:'lead', id:'1', focus:false})
})
