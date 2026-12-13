import { expect, test } from 'vitest'
import { deriveState, summarize } from './summarize'
import type { Entry } from './types'

const todoWrite = (id: string, todos: unknown): Entry => ({ kind: 'tool', id, name: 'TodoWrite', input: { todos } })

test('목표는 첫 사용자 메시지다', () => {
  const entries: Entry[] = [{ kind: 'assistant', id: 'a', text: '네' }, { kind: 'user', id: 'u1', text: '  화면을 만들어줘  ' }, { kind: 'user', id: 'u2', text: '다음' }]
  expect(summarize(entries).goal).toBe('화면을 만들어줘')
  expect(summarize([]).goal).toBeNull()
})

test('할 일은 마지막 TodoWrite의 목록이다', () => {
  const s = summarize([
    todoWrite('t1', [{ content: 'A', status: 'pending', activeForm: 'A 하는 중' }]),
    todoWrite('t2', [
      { content: 'A', status: 'completed', activeForm: 'A 하는 중' },
      { content: 'B', status: 'in_progress', activeForm: 'B 하는 중' },
      { content: 'C', status: 'pending' },
    ]),
  ])
  expect(s.todoDone).toBe(1)
  expect(s.todoTotal).toBe(3)
  expect(s.todos[1]).toEqual({ content: 'B', status: 'in_progress', activeForm: 'B 하는 중' })
})

test('모양이 틀린 할 일 항목은 버린다', () => {
  const s = summarize([todoWrite('t1', [{ content: 'A', status: 'completed' }, { status: 'pending' }, { content: 'X', status: '이상함' }, null])])
  expect(s.todos).toEqual([{ content: 'A', status: 'completed' }])
  expect(summarize([todoWrite('t1', '목록 아님')]).todoTotal).toBe(0)
})

test('상태 판정 순서: 오류, 응답 대기, 실행 중, 대기', () => {
  expect(deriveState({ sdkState: 'running', pendingCount: 1, errored: true })).toBe('error')
  expect(deriveState({ sdkState: 'running', pendingCount: 1, errored: false })).toBe('requires_action')
  expect(deriveState({ sdkState: 'requires_action', pendingCount: 0, errored: false })).toBe('requires_action')
  expect(deriveState({ sdkState: 'running', pendingCount: 0, errored: false })).toBe('running')
  expect(deriveState({ sdkState: 'idle', pendingCount: 0, errored: false })).toBe('idle')
  expect(deriveState({ sdkState: null, pendingCount: 0, errored: false })).toBe('idle')
})
