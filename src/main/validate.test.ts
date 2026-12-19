import { expect, test } from 'vitest'
import { isAnswer, isMode } from './validate'

test('허용한 모드만 통과한다', () => {
  for (const m of ['default', 'acceptEdits', 'plan', 'auto', 'readOnly', 'autoApprove', 'fullAccess', 'allowAll']) expect(isMode(m)).toBe(true)
  for (const m of ['bypassPermissions', 'dontAsk', 'agent-full-access', 'danger-full-access', '', null, 1]) expect(isMode(m)).toBe(false)
})

test('답의 모양을 검사한다', () => {
  expect(isAnswer({ kind: 'allow' })).toBe(true)
  expect(isAnswer({ kind: 'deny' })).toBe(true)
  expect(isAnswer({ kind: 'allowAlways' })).toBe(true)
  expect(isAnswer({ kind: 'answers', answers: { q: 'A', r: ['B', 'C'] } })).toBe(true)
  expect(isAnswer({ kind: 'answers', answers: { q: 1 } })).toBe(false)
  expect(isAnswer({ kind: 'answers' })).toBe(false)
  expect(isAnswer({ kind: '기타' })).toBe(false)
  expect(isAnswer(null)).toBe(false)
})
