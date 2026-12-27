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

test('지금 차례의 승인 취소와 실행 종료를 구분하고 종료 뒤에는 자동 허용하지 않는다', async () => {
  const autoAllow = vi.fn((name: string) => name === 'Read')
  const changed = vi.fn()
  const p = new PendingRequests(changed, { autoAllow })
  const waiting = p.ask('Edit', {}, opts('edit'))
  p.cancelAll()
  expect((await waiting).behavior).toBe('deny')
  expect((await p.ask('Read', {}, opts('next'))).behavior).toBe('allow')
  const other = p.ask('Edit', {}, opts('again'))
  p.close()
  p.close()
  expect((await other).behavior).toBe('deny')
  autoAllow.mockClear()
  changed.mockClear()
  expect(await p.ask('Read', {}, opts('late'))).toEqual({ behavior:'deny', message:CANCEL_MESSAGE })
  expect(autoAllow).not.toHaveBeenCalled()
  expect(changed).not.toHaveBeenCalled()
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

test('항상 허용은 규칙을 저장하고 이번 호출을 허용한다', async () => {
  const save = vi.fn()
  const always = vi.fn(() => ({ labels: ['Bash(npm test:*)'], save }))
  const p = new PendingRequests(() => {}, { always })
  const result = p.ask('Bash', { command: 'npm test' }, { ...opts('r1'), suggestions: [] })
  expect(always).toHaveBeenCalledWith('Bash', { command: 'npm test' }, expect.objectContaining({ suggestions: [] }))
  expect(p.list()).toEqual([{ id: 'r1', kind: 'permission', toolName: 'Bash', input: { command: 'npm test' }, always: ['Bash(npm test:*)'] }])
  p.answer('r1', { kind: 'allowAlways' })
  expect(await result).toEqual({ behavior: 'allow', updatedInput: { command: 'npm test' } })
  expect(save).toHaveBeenCalledTimes(1)
})

test('저장할 규칙이 없는 요청에 항상 허용이 오면 거부한다', async () => {
  const p = new PendingRequests(() => {}, { always: () => null })
  const result = p.ask('Bash', { command: 'rm -rf /' }, opts('r1'))
  expect(p.list()[0]).not.toHaveProperty('always')
  p.answer('r1', { kind: 'allowAlways' })
  expect(await result).toEqual({ behavior: 'deny', message: DENY_MESSAGE })
})

test('저장이 실패해도 사용자가 허용한 호출은 허용한다', async () => {
  const p = new PendingRequests(() => {}, { always: () => ({ labels: ['Edit (모든 호출)'], save: () => { throw new Error('디스크') } }) })
  const result = p.ask('Edit', {}, opts('r1'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(p.answer('r1', { kind: 'allowAlways' })).toBe(true)
  expect(await result).toEqual({ behavior: 'allow', updatedInput: {} })
})

test('저장된 규칙에 맞는 호출은 카드 없이 허용하고 질문은 늘 묻는다', async () => {
  const onChange = vi.fn()
  const always = vi.fn(() => ({ labels: ['x'], save: () => {} }))
  const p = new PendingRequests(onChange, { autoAllow: (name) => name === 'Bash' || name === 'AskUserQuestion', always })
  expect(await p.ask('Bash', { command: 'npm test' }, opts('r1'))).toEqual({ behavior: 'allow', updatedInput: { command: 'npm test' } })
  expect(onChange).not.toHaveBeenCalled()
  p.ask('AskUserQuestion', { questions: [{ question: '계속?' }] }, opts('q1'))
  expect(p.list()).toHaveLength(1)
  expect(always).not.toHaveBeenCalled()
})

test('승인 뒤에는 취소 구독이 남지 않고 이전 신호가 같은 id의 새 승인을 취소하지 않는다', async () => {
  const p = new PendingRequests(() => {})
  const ac = new AbortController()
  const remove = vi.spyOn(ac.signal, 'removeEventListener')
  const old = p.ask('Read', {}, opts('reuse', ac.signal))
  p.answer('reuse', { kind: 'allow' })
  await old
  const current = p.ask('Read', {}, opts('reuse'))
  ac.abort()
  expect(p.list()).toHaveLength(1)
  expect(remove).toHaveBeenCalledTimes(1)
  p.answer('reuse', { kind: 'allow' })
  expect((await current).behavior).toBe('allow')
})

test('동시에 중복된 승인 id는 두 번째 요청만 거부하고 첫 기다림을 유지한다', async () => {
  const p = new PendingRequests(() => {})
  const first = p.ask('Edit', { path: 'first' }, opts('repeat'))
  const duplicate = p.ask('Edit', { path: 'second' }, opts('repeat'))
  expect(p.list()[0]).toMatchObject({ input: { path: 'first' } })
  p.answer('repeat', { kind: 'allow' })
  expect(await first).toEqual({ behavior: 'allow', updatedInput: { path: 'first' } })
  expect((await duplicate).behavior).toBe('deny')
})
