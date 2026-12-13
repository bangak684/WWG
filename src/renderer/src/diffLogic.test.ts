import { expect, test } from 'vitest'
import type { FileDiff } from '../../shared/types'
import { diffCounts, diffMessage } from './diffLogic'

const diff = (over: Partial<FileDiff>): FileDiff => ({ path: 'a', status: 'text', lines: [], truncated: false, ...over })

test('줄을 보여 줄 수 없을 때만 안내한다', () => {
  expect(diffMessage(diff({ status: 'gone' }))).toBe('지금은 변경된 파일이 아닙니다.')
  expect(diffMessage(diff({ status: 'binary' }))).toContain('바이너리')
  expect(diffMessage(diff({ status: 'folder' }))).toContain('새 폴더')
  expect(diffMessage(diff({}))).toContain('바뀐 줄이 없습니다')
  expect(diffMessage(diff({ lines: [{ kind: 'add', text: 'x', oldNo: null, newNo: 1 }] }))).toBeNull()
})

test('추가·삭제 줄 수를 센다', () => {
  expect(diffCounts([
    { kind: 'hunk', text: '@@', oldNo: null, newNo: null },
    { kind: 'add', text: 'a', oldNo: null, newNo: 1 },
    { kind: 'add', text: 'b', oldNo: null, newNo: 2 },
    { kind: 'del', text: 'c', oldNo: 1, newNo: null },
    { kind: 'ctx', text: 'd', oldNo: 2, newNo: 3 },
  ])).toEqual({ added: 2, deleted: 1 })
})
