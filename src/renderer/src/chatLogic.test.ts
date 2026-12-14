import { expect, test } from 'vitest'
import type { Entry } from '../../shared/types'
import { buildAnswers, clip, elapsed, errorText, findIn, groupTurns, lastUserText, shouldSend, toMarkdown, toolSummary, workSummary, type ThreadItem } from './chatLogic'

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

const user = (id: string): Entry => ({ kind: 'user', id, text: id })
const say = (id: string): Entry => ({ kind: 'assistant', id, text: id })
const tool = (id: string, name = 'Bash'): Entry => ({ kind: 'tool', id, name, input: {} })
// 묶음은 [항목들], 마지막 턴의 묶음은 뒤에 *
const shape = (items: ThreadItem[]) => items.map((i) => (i.kind === 'work' ? `[${i.entries.map((e) => e.id).join(' ')}]${i.current ? '*' : ''}` : i.entry.id))

test('한 턴의 도구 기록과 중간 글은 한 묶음이 되고 마지막 답은 밖에 남는다', () => {
  expect(shape(groupTurns([user('u1'), say('a1'), tool('t1'), tool('t2'), say('a2'), tool('t3'), say('a3')]))).toEqual(['u1', '[a1 t1 t2 a2 t3]*', 'a3'])
})

test('턴마다 따로 묶고 마지막 턴의 묶음만 current다', () => {
  expect(shape(groupTurns([user('u1'), tool('t1'), tool('t2'), say('a1'), user('u2'), tool('t3'), tool('t4')]))).toEqual(['u1', '[t1 t2]', 'a1', 'u2', '[t3 t4]*'])
  expect(shape(groupTurns([user('u1'), tool('t1'), tool('t2'), say('a1'), user('u2')]))).toEqual(['u1', '[t1 t2]', 'a1', 'u2'])
})

test('도구가 없는 턴과 항목이 하나뿐인 묶음은 그대로 둔다', () => {
  expect(shape(groupTurns([user('u1'), say('a1'), user('u2'), tool('t1'), say('a2')]))).toEqual(['u1', 'a1', 'u2', 't1', 'a2'])
})

test('사용자 글 없이 시작하는 기록도 묶는다', () => {
  expect(shape(groupTurns([tool('t1'), tool('t2'), say('a1')]))).toEqual(['[t1 t2]*', 'a1'])
  expect(groupTurns([])).toEqual([])
})

test('묶음 요약은 도구를 종류별로 센다', () => {
  expect(workSummary([say('a'), tool('1', 'Read'), tool('2', 'Edit'), tool('3', 'Write'), tool('4', 'Bash'), tool('5', 'Grep'), tool('6', 'TodoWrite'), tool('7', 'Agent')])).toBe('읽기 1, 편집 2, 명령 1, 검색 1, 그 밖 1, 하위 에이전트 1')
})

test('알림 글은 묶음에 넣지 않고 따로 보인다', () => {
  const tool = (id: string): Entry => ({ kind: 'tool', id, name: 'Read', input: {} })
  const items = groupTurns([{ kind: 'user', id: 'u1', text: '이어서' }, { kind: 'note', id: 'n1', text: '대화를 압축했습니다' }, tool('t1'), tool('t2'), { kind: 'assistant', id: 'a1', text: '끝' }])
  expect(items.map((i) => (i.kind === 'entry' ? i.entry.id : i.entries.map((e) => e.id)))).toEqual(['u1', 'n1', ['t1', 't2'], 'a1'])
})

test('글에서 찾는 말이 나오는 자리를 대소문자 구분 없이 모두 찾는다', () => {
  expect(findIn('Hello, hello! HELLO', 'hello')).toEqual([0, 7, 14])
  expect(findIn('확인했습니다. 다시 확인', '확인')).toEqual([0, 11])
  expect(findIn('aaa', 'aa')).toEqual([0]) // 겹치지 않게
  expect(findIn('abc', '')).toEqual([])
  expect(findIn('abc', 'x')).toEqual([])
})

test('대화를 Markdown으로 옮긴다. 도구 기록과 알림은 빼고 오류는 남긴다', () => {
  const entries: Entry[] = [
    { kind: 'user', id: 'u1', text: '파일을 만들어줘', images: 2 },
    { kind: 'tool', id: 't1', name: 'Write', input: {} },
    { kind: 'assistant', id: 'a1', text: '만들었습니다.' },
    { kind: 'note', id: 'n1', text: '압축됨' },
    { kind: 'error', id: 'e1', text: '끊겼습니다' },
  ]
  expect(toMarkdown('새 파일', entries)).toBe('# 새 파일\n\n## 나\n\n파일을 만들어줘\n\n(이미지 2장)\n\n## 답\n\n만들었습니다.\n\n> 오류: 끊겼습니다\n')
})

test('마지막으로 보낸 글을 돌려준다', () => {
  expect(lastUserText([{ kind: 'user', id: 'u1', text: '첫 글' }, { kind: 'assistant', id: 'a1', text: '답' }, { kind: 'user', id: 'u2', text: '둘째 글' }, { kind: 'assistant', id: 'a2', text: '답' }])).toBe('둘째 글')
  expect(lastUserText([])).toBe('')
})

test('걸린 시간을 짧게 적는다', () => {
  expect(elapsed(0)).toBe('0초')
  expect(elapsed(59_900)).toBe('59초')
  expect(elapsed(72_000)).toBe('1분 12초')
  expect(elapsed(3_780_000)).toBe('1시간 3분')
})
