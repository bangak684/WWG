import { expect, test } from 'vitest'
import { buildAnswers, clip, errorText, shouldSend, toolSummary } from './chatLogic'

test('Enter만 전송한다. 한글 조합 중과 Shift+Enter는 전송하지 않는다', () => {
  expect(shouldSend({ key: 'Enter', shiftKey: false, isComposing: false })).toBe(true)
  expect(shouldSend({ key: 'Enter', shiftKey: false, isComposing: true })).toBe(false)
  expect(shouldSend({ key: 'Enter', shiftKey: true, isComposing: false })).toBe(false)
  expect(shouldSend({ key: 'a', shiftKey: false, isComposing: false })).toBe(false)
})

test('도구 한 줄 요약', () => {
  expect(toolSummary('Bash', { command: 'npm test' })).toBe('npm test')
  expect(toolSummary('Edit', { file_path: 'src/App.tsx', old_string: 'a' })).toBe('src/App.tsx')
  expect(toolSummary('Unknown', null)).toBe('')
  expect(toolSummary('Bash', { command: 'x'.repeat(200) })).toHaveLength(120)
  expect(toolSummary('Bash', { command: 'cd /tmp &&\n  ls -la' })).toBe('cd /tmp && ls -la')
  expect(toolSummary('Mystery', { count: 3, note: '처음 나오는 글' })).toBe('처음 나오는 글')
})

test('질문 답을 모은다', () => {
  const qs = [
    { question: '형식?', header: '형식', options: [], multiSelect: false },
    { question: '구역?', header: '구역', options: [], multiSelect: true },
    { question: '이름?', header: '이름', options: [], multiSelect: false },
  ]
  expect(buildAnswers(qs, { '형식?': ['요약'], '구역?': ['서론', '결론'], '이름?': ['A'] }, { '이름?': '직접 쓴 답' }))
    .toEqual({ '형식?': '요약', '구역?': ['서론', '결론'], '이름?': '직접 쓴 답' })
})

test('답하지 않은 질문은 넣지 않는다', () => {
  const qs = [
    { question: '형식?', header: '형식', options: [], multiSelect: false },
    { question: '구역?', header: '구역', options: [], multiSelect: true },
  ]
  expect(buildAnswers(qs, { '구역?': [] }, { '형식?': '   ' })).toEqual({})
})

test('오류 글에서 Electron 머리말을 뗀다', () => {
  expect(errorText(new Error("Error invoking remote method 'wwg:send': Error: 잘못된 요청"))).toBe('잘못된 요청')
  expect(errorText('그냥 글')).toBe('그냥 글')
})

test('긴 글은 잘라서 보여 준다', () => {
  expect(clip('abc', 10)).toBe('abc')
  expect(clip('x'.repeat(30), 10)).toBe('x'.repeat(10) + '\n… (잘림)')
})
