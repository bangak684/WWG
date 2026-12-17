import { expect, test, vi } from 'vitest'
import { boardRows, matchesSession, prepareTabs, tabStep } from './workspace'
import { shortcutOf } from './shortcuts'
import type { Found, Row } from './store'

const session = (id: string, patch: Partial<Row> = {}): Found => ({
  dir: '/repo/프로젝트'.normalize('NFD'),
  row: { key: id, sessionId: id, agent: 'deepseek', title: '메인 화면', state: 'idle', lastModified: 4, needsAnswer: false, unread: false, ...patch },
})

test('폴더·제목·표시 이름·브랜치를 조합하고 한글 조합형을 구분하지 않는다', () => {
  const s = session('d', { worktree: 'wwg/demo' })
  expect(matchesSession(s, '프로젝트 메인 harness DEMO', [{ id: 'deepseek', name: 'DeepSeek Harness' }])).toBe(true)
  expect(matchesSession(s, '프로젝트 다른')).toBe(false)
})

test('확인 요청·실행 중·읽지 않은 결과를 우선 표시하고 오류 및 고정을 모아 본다', () => {
  const items = [session('closed', { opening: '실패' }), session('err', { state: 'error', unread: true }), session('doing', { state: 'running' }), session('ask', { needsAnswer: true, state: 'requires_action' })]
  const groups = boardRows(items, ['err'], '', [])
  const ids = (list: Found[]) => list.map((i) => i.row.key)
  expect(ids(groups.all)).toEqual(['ask', 'doing', 'err', 'closed'])
  expect(ids(groups.waiting)).toEqual(['ask', 'err'])
  expect(ids(groups.error)).toEqual(['err', 'closed'])
  expect(ids(groups.pinned)).toEqual(['err'])
  expect(ids(groups.running)).toEqual(['doing'])
  expect(ids(items)).toEqual(['closed', 'err', 'doing', 'ask'])
  expect(boardRows(items, [], 'nothing', []).all).toEqual([])
})

test('탭과 응답 대기 이동은 끝에서 순환하며 조합 중에는 단축키를 막는다', () => {
  const key = { code: 'KeyJ', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }
  expect(shortcutOf(key)).toEqual({ type: 'nextWaiting' })
  expect(shortcutOf({ ...key, isComposing: true })).toBeNull()
  expect(shortcutOf({ ...key, code: 'KeyL' })).toEqual({ type: 'home' })
  expect(shortcutOf({ ...key, code: 'BracketLeft' })).toEqual({ type: 'tab', delta: -1 })
  expect(tabStep(['a', 'b'], 'a', -1)).toBe('b')
  expect(tabStep(['a', 'b'], 'b', 1)).toBe('a')
  expect(tabStep(['a', 'b'], 'other', 1)).toBe('a')
  expect(tabStep([], 'a', 1)).toBeNull()
})

test('여러 CLI에 공통 초안을 한 번씩 준비하고 실패한 CLI만 따로 알린다', async () => {
  const seed = vi.fn()
  const open = vi.fn(async (id: string) => { if (id === 'bad') throw Error('실패'); return 'tab-' + id })
  const result = await prepareTabs(['a','bad','b','a'], open, seed, '검토해 줘')
  expect(open).toHaveBeenCalledTimes(3)
  expect(seed.mock.calls).toEqual([['tab-a', '검토해 줘'], ['tab-b', '검토해 줘']])
  expect(result.keys).toEqual(['tab-a','tab-b'])
  expect(result.failures.map((f) => f.id)).toEqual(['bad'])
  await prepareTabs(['c'], open, seed, ' ')
  expect(seed).toHaveBeenCalledTimes(2)
})
