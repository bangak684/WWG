import { expect, test, vi } from 'vitest'
import { CANCEL_MESSAGE, DENY_MESSAGE, PendingRequests } from './permissions'

const opts = (id: string, signal = new AbortController().signal) => ({ signal, toolUseID: id })

test('승인하면 원래 입력으로 허용한다', async () => {
  const onChange = vi.fn()
  const p = new PendingRequests(onChange)
  const result = p.ask('Bash', { command: 'ls' }, opts('r1'))
  expect(p.list()).toEqual([{ id: 'r1', kind: 'permission', toolName: 'Bash', input: { command: 'ls' } }])
  expect(p.answer('r1', { kind: 'allow' })).toBe(true)
  expect(await result).toEqual({ behavior: 'allow', updatedInput: { command: 'ls' } })
  expect(p.list()).toEqual([])
  expect(onChange).toHaveBeenLastCalledWith([])
})

test('거절하면 정해진 문구로 거부한다', async () => {
  const p = new PendingRequests(() => {})
  const result = p.ask('Edit', { file_path: 'a' }, opts('r1'))
  p.answer('r1', { kind: 'deny' })
  expect(await result).toEqual({ behavior: 'deny', message: DENY_MESSAGE })
})

test('AskUserQuestion은 질문으로 올라오고 답을 questions와 함께 돌려준다', async () => {
  const questions = [{ question: '어느 쪽?', header: '선택', options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }], multiSelect: false }]
  const p = new PendingRequests(() => {})
  const result = p.ask('AskUserQuestion', { questions }, opts('q1'))
  expect(p.list()).toEqual([{ id: 'q1', kind: 'question', questions }])
  p.answer('q1', { kind: 'answers', answers: { '어느 쪽?': 'A' } })
  expect(await result).toEqual({ behavior: 'allow', updatedInput: { questions, answers: { '어느 쪽?': 'A' } } })
})

test('신호가 끊기면 목록에서 빠지고 취소 문구로 거부한다', async () => {
  const ac = new AbortController()
  const p = new PendingRequests(() => {})
  const result = p.ask('Bash', {}, opts('r1', ac.signal))
  ac.abort()
  expect(await result).toEqual({ behavior: 'deny', message: CANCEL_MESSAGE })
  expect(p.list()).toEqual([])
  expect(p.answer('r1', { kind: 'allow' })).toBe(false)
})

test('cancelAll은 대기 중인 요청을 모두 푼다', async () => {
  const p = new PendingRequests(() => {})
  const a = p.ask('Bash', {}, opts('r1'))
  const b = p.ask('Edit', {}, opts('r2'))
  p.cancelAll()
  expect(await Promise.all([a, b])).toEqual([{ behavior: 'deny', message: CANCEL_MESSAGE }, { behavior: 'deny', message: CANCEL_MESSAGE }])
  expect(p.list()).toEqual([])
})

test('요청 종류와 맞지 않는 답은 거부로 처리한다', async () => {
  const p = new PendingRequests(() => {})
  const perm = p.ask('Bash', { command: 'rm' }, opts('r1'))
  p.answer('r1', { kind: 'answers', answers: {} })
  expect(await perm).toEqual({ behavior: 'deny', message: DENY_MESSAGE })
})

test('모양이 틀린 질문은 화면이 그릴 수 있는 모양으로 고쳐 올린다', () => {
  const p = new PendingRequests(() => {})
  p.ask('AskUserQuestion', { questions: [{ question: '계속?' }, null, { header: '질문 없음' }] }, opts('q1'))
  expect(p.list()).toEqual([{ id: 'q1', kind: 'question', questions: [{ question: '계속?', header: '', options: [], multiSelect: false }] }])
  p.ask('AskUserQuestion', { questions: '목록 아님' }, opts('q2'))
  expect(p.list()[1]).toEqual({ id: 'q2', kind: 'permission', toolName: 'AskUserQuestion', input: { questions: '목록 아님' } })
})
