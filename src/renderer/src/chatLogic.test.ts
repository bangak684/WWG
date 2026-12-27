import { expect, test } from 'vitest'
import type { Entry } from '../../shared/types'
import { startModel, questionEnter, readyAnswers, visiblePicks, showStart, inputGuide, modelStatus, workOpen, readingRange, threadStart, restoreTop, matchIndex, requestJump, sendAnswer, editDraft, draftAfterSend, initialDraft, buildAnswers, clip, elapsed, errorText, findIn, groupTurns, lastUserText, shouldSend, toMarkdown, toolSummary, workSummary, type ThreadItem } from './chatLogic'

test('새 세션은 선택 상자의 모델 이름을 쓰고 Claude Code만 기본 모델로 안내한다', () => {
  const models = [{ value: 'opus[1m]', displayName: 'Opus', supportsAutoMode: true }]
  expect(startModel({ agent: 'claude', model: null }, models)).toBe('기본 모델')
  expect(startModel({ agent: 'claude', model: 'opus[1m]' }, models)).toBe('Opus')
  expect(startModel({ agent: 'claude', model: 'opus' }, models)).toBe('Opus')
  expect(startModel({ agent: 'claude', model: '별칭' }, [])).toBe('별칭')
  expect(startModel({ agent: 'oc', model: '다른 모델' }, [])).toBe('다른 모델')
  expect(startModel({ agent: 'oc', model: null }, [])).toBe('모델 이름을 아직 받지 못했습니다.')
})

test('직접 쓴 답이 있는 질문만 선택 표시를 풀고 빈칸이면 선택을 다시 보인다', () => {
  expect(visiblePicks(['가', '나'], ' 다른 답 ')).toEqual([])
  expect(visiblePicks(['가', '나'], '  ')).toEqual(['가', '나'])
  expect(visiblePicks(undefined, undefined)).toEqual([])
})

test('질문 입력칸의 Enter는 제출하고 조합·⌘·반복은 막으며 단추의 Enter는 그대로 둔다', () => {
  const enter = { key: 'Enter', shiftKey: false, isComposing: false }
  expect(questionEnter(enter, true)).toBe('submit')
  expect(questionEnter(enter, false)).toBeNull()
  expect(questionEnter({ ...enter, key: 'Tab' }, true)).toBeNull()
  expect(questionEnter({ ...enter, isComposing: true }, true)).toBe('block')
  expect(questionEnter({ ...enter, keyCode: 229 }, true)).toBe('block')
  expect(questionEnter({ ...enter, metaKey: true }, true)).toBe('block')
  expect(questionEnter({ ...enter, metaKey: true }, false)).toBe('block')
  expect(questionEnter({ ...enter, repeat: true }, true)).toBe('block')
})

test('모든 질문에 답했고 전송 중이 아닐 때만 답변을 제출한다', () => {
  const questions = ['하나', '둘'].map((question) => ({ question, header: '', options: [], multiSelect: false }))
  const picks = { 하나: ['가'] }
  expect(readyAnswers(questions, picks, { 둘: '  ' }, false)).toBeNull()
  expect(readyAnswers(questions, picks, { 둘: '나' }, true)).toBeNull()
  expect(readyAnswers(questions, picks, { 둘: ' 나 ' }, false)).toEqual({ 하나: '가', 둘: '나' })
})

test('객체 내장 속성과 같은 질문 문구도 일반 문자열로 처리한다', () => {
  const questions = ['constructor', '__proto__'].map(question => ({ question, header:'', options:[], multiSelect:false }))
  expect(readyAnswers(questions, {}, {}, false)).toBeNull()
  const typed = Object.fromEntries(questions.map(q => [q.question, '응답']))
  expect(readyAnswers(questions, {}, typed, false)).toEqual(typed)
})

test('새 세션 안내는 기록·응답·요청이 없는 대기 상태에서만 보인다', () => {
  const fresh = { key: 'new:1', entries: [], state: 'idle' as const, pending: [], streamingText: '' }
  expect(showStart(fresh)).toBe(true)
  expect(showStart({ ...fresh, key: '저장됨' })).toBe(false)
  expect(showStart({ ...fresh, entries: [{ kind: 'user', id: 'u', text: '글' }] })).toBe(false)
  for (const state of ['running', 'requires_action', 'error'] as const) expect(showStart({ ...fresh, state })).toBe(false)
  expect(showStart({ ...fresh, streamingText: '답' })).toBe(false)
  expect(showStart({ ...fresh, pending: [{ kind: 'question', id: 'q', questions: [] }] })).toBe(false)
})

test('이미지 블록을 지원하지 않는 CLI도 일반 대화에서 파일로 첨부한다', () => {
  for (const cap of [undefined, true, false]) expect(inputGuide(cap).attach).toContain('이미지')
  expect(inputGuide(true).hint).toContain('붙여넣')
  expect(inputGuide(false).hint).toContain('파일 경로')
})

test('모델 목록을 읽는 중·실패·빈 목록·선택 가능 상태를 구별한다', () => {
  expect(modelStatus(null)).toBe('모델 목록 읽는 중…')
  expect(modelStatus('error')).toBe('모델 목록을 읽지 못했습니다.')
  expect(modelStatus([])).toBe('모델 목록이 없습니다.')
  expect(modelStatus([{ value: 'm', displayName: '모델', supportsAutoMode: false }])).toBeNull()
})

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

test('⌘Enter는 권한 대기가 없을 때만 전송하고 일반 Enter는 그대로 보낸다', () => {
  const enter = { key: 'Enter', shiftKey: false, isComposing: false, metaKey: true }
  expect(shouldSend(enter, true)).toBe(false)
  expect(shouldSend(enter, false)).toBe(true)
  expect(shouldSend({ ...enter, metaKey: false }, true)).toBe(true)
  for (const flag of ['repeat', 'isComposing', 'defaultPrevented', 'altKey', 'ctrlKey']) {
    expect(shouldSend({ ...enter, [flag]: true }, false)).toBe(false)
  }
})

test('갈라낸 글은 처음에만 채우고 수정하거나 비운 초안도 그대로 둔다', () => {
  const first = initialDraft(undefined, '원문')
  expect(first.text).toBe('원문')
  expect(initialDraft({ ...first, text: '수정' }, '원문').text).toBe('수정')
  expect(initialDraft({ ...first, text: '' }, '원문').text).toBe('')
  expect(initialDraft(draftAfterSend(first, first, true), '원문').text).toBe('')
})

test('전송 성공은 보낸 글과 이미지만 지우고 새 입력과 다시 붙인 이미지를 남긴다', () => {
  const image = { id: 1, name: '가', size: 2, upload: new File(['hi'], '가.png', { type: 'image/png' }) }
  const added = { ...image, id: 2 }
  const sent = { ...initialDraft(undefined, '보냄'), images: [image] }
  const current = { ...sent, text: '보냄다음', images: [image, added], sending: true }
  expect(draftAfterSend(current, sent, true)).toMatchObject({ text: '다음', images: [added], sending: false })
  expect(draftAfterSend({ ...current, text: '다른 글', images: [added] }, sent, true)).toMatchObject({ text: '다른 글', images: [added] })
  expect(draftAfterSend(sent, sent, true)).toMatchObject({ text: '', images: [] })
})

test('전송 취소와 실패는 현재 초안을 남기고 전송 중 표시를 푼다', () => {
  const sent = { ...initialDraft(undefined, '처음'), images: [{ id: 1, name: '가', size: 2, upload: new File(['hi'], '가.png', { type: 'image/png' }) }] }
  const current = { ...sent, text: '수정', sending: true }
  expect(draftAfterSend(current, sent, false)).toEqual({ ...current, sending: false })
  expect(draftAfterSend(current, sent, false, '실패')).toEqual({ ...current, sending: false, error: '실패' })
})

test('보내는 동안 원문을 지웠다가 다시 쓴 글은 내용이 같아도 남긴다', () => {
  const sent = initialDraft(undefined, '다시')
  const cleared = editDraft({ ...sent, sending: true }, '')
  const retyped = editDraft(cleared, '다시')
  expect(draftAfterSend(retyped, sent, true).text).toBe('다시')
  const appended = editDraft({ ...sent, sending: true }, '다시 다음')
  expect(draftAfterSend(appended, sent, true).text).toBe(' 다음')
})

test('처음에는 최근 200개만 보이고 읽는 중에는 새 항목이 와도 시작 ID를 지킨다', () => {
  const entries = Array.from({ length: 401 }, (_, i) => say(String(i)))
  expect(threadStart(entries)).toBe(201)
  expect(threadStart([...entries, say('새 글')], '201')).toBe(201)
  expect(threadStart(entries, '201', true)).toBe(1)
  expect(threadStart(entries, '1', true)).toBe(0)
  expect(threadStart(entries, '사라짐')).toBe(201)
  expect(threadStart([])).toBe(0)
})

test('앞에 대화를 추가하거나 세션에 돌아오면 항목 안의 상대 위치를 복원한다', () => {
  expect(restoreTop(100, 380, -20)).toBe(500)
  expect(restoreTop(0, 480, -20)).toBe(500)
  expect(restoreTop(500, -20, -20)).toBe(500)
})

test('펼친 대화의 찾기 결과가 바뀌어도 같은 글과 위치를 유지한다', () => {
  const node = {}
  const hit = { node, offset: 7 }
  expect(matchIndex([{ node, offset: 1 }, { node: {}, offset: 7 }, hit], hit, 0)).toBe(2)
  expect(matchIndex([hit, hit], { node: {}, offset: 0 }, 1)).toBe(1)
  expect(matchIndex([hit], undefined, 3)).toBe(0)
  expect(matchIndex([], hit, 1)).toBe(0)
})

test('화면 밖 질문과 승인으로 이동하고 보이는 요청에는 이동 단추를 숨긴다', () => {
  const q = { id: 'q', kind: 'question' as const, top: 410, bottom: 500 }
  const a = { id: 'a', kind: 'permission' as const, top: 520, bottom: 620 }
  expect(requestJump([q], 100, 400)).toEqual({ id: 'q', label: '질문 1건 보기 ↓' })
  expect(requestJump([q, a], 100, 400)).toEqual({ id: 'q', label: '응답 2건 보기 ↓' })
  expect(requestJump([q, a], 400, 510)).toEqual({ id: 'a', label: '승인 요청 보기 ↓' })
  expect(requestJump([q, a], 510, 700)).toEqual({ id: 'q', label: '질문 1건 보기 ↑' })
  expect(requestJump([q], 400, 510)).toBeNull()
})

test('같은 세션과 카드의 중복 응답만 막고 실패 뒤에는 다시 보낸다', async () => {
  let calls = 0
  const send = async () => { calls++ }
  const first = sendAnswer('s', 'r', send)
  expect(sendAnswer('s', 'r', send)).toBeNull()
  await sendAnswer('다른 세션', 'r', send)
  await first
  expect(calls).toBe(2)
  await expect(sendAnswer('s', 'r', async () => { throw new Error('실패') })).rejects.toThrow('실패')
  await sendAnswer('s', 'r', send)
  expect(calls).toBe(3)
})

test('아래로 돌아가면 최근 범위를 따라가고 직접 펼친 앞부분은 유지한다', () => {
  expect(readingRange('첫 글', false, false)).toEqual({ first: undefined, away: false })
  expect(readingRange('첫 글', true, false)).toEqual({ first: '첫 글', away: true })
  expect(readingRange('첫 글', false, true)).toEqual({ first: '첫 글', away: false })
})

test('읽던 작업 기록이 접히면 다음 글로 건너뛰지 않고 묶음의 머리를 보인다', () => {
  expect(restoreTop(0, 600, -200, 36)).toBe(600)
  expect(restoreTop(0, 600, -200, 500)).toBe(800)
})

test('펼친 작업 기록은 앞쪽 항목이 같은 묶음에 들어와도 유지하고 실행이 끝나면 자동으로 접는다', () => {
  const entries = [say('앞'), tool('기존'), tool('뒤')]
  expect(workOpen(entries, false, new Set(['기존']))).toBe(true)
  expect(workOpen(entries, true, new Set())).toBe(true)
  expect(workOpen(entries, false, new Set())).toBe(false)
})
