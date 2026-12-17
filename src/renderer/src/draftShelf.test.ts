import { afterEach, expect, test, vi } from 'vitest'
import type { StoredDraft } from '../../shared/types'

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })
const row = { id: 'a', kind: 'session' as const, title: '제목', text: '작성 중', agent: 'codex', dir: '/test', session: null }

test('초안별로 실패를 추적하고, 재시도는 최신 변경 또는 삭제만 전달한다', async () => {
  const shelf = await import('./draftShelf')
  let ready = false
  const writeDraft = vi.fn(async (_d: StoredDraft) => { if (!ready) throw new Error('저장 불가') })
  vi.stubGlobal('window', { wwg: { writeDraft } })
  shelf.putDraft(row)
  shelf.putDraft({ ...row, id: 'b' })
  await vi.waitFor(() => expect(shelf.draftIssue()).toContain('2개'))
  shelf.putDraft({ ...row, text: '최근 글' })
  shelf.discardDraft(shelf.getDraft('b')!)
  await Promise.resolve()
  expect(shelf.getDraft('b')).toBeUndefined()
  ready = true
  writeDraft.mockClear()
  await shelf.retryDraftWrites()
  expect(writeDraft.mock.calls.map(([d]) => [d.id, d.text])).toEqual([['a', '최근 글'], ['b', '']])
  expect(shelf.draftIssue()).toBe('')
  expect(shelf.getDraft('a')?.text).toBe('최근 글')
})

test('이전 저장의 늦은 실패는 최신 저장의 성공을 뒤집지 않고 읽기 경고는 보존한다', async () => {
  const shelf = await import('./draftShelf')
  let fail!: () => void
  const writeDraft = vi.fn().mockImplementationOnce(() => new Promise<void>((_, reject) => {
    fail = () => reject(new Error('키체인 잠김'))
  })).mockResolvedValue(undefined)
  vi.stubGlobal('window', { wwg: { writeDraft, savedDrafts: async () => ({ items: [], failed: true }) } })
  await shelf.restoreDrafts()
  shelf.putDraft(row)
  shelf.putDraft({ ...row, text: '최종' })
  await Promise.resolve()
  fail()
  await Promise.resolve()
  await shelf.retryDraftWrites()
  expect(writeDraft).toHaveBeenCalledTimes(2)
  expect(shelf.getDraft('a')?.text).toBe('최종')
  expect(shelf.draftIssue()).toContain('불러오지 못했습니다')
})
