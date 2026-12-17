import { expect, test } from 'vitest'
import { applyOps, COMPACTED_NOTE, RESULT_LIMIT, toOps } from './entries'

const assistant = {
  type: 'assistant', uuid: 'a1', parent_tool_use_id: null,
  message: { content: [
    { type: 'text', text: '고치겠습니다.' },
    { type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: 'a.ts' } },
  ] },
}
const toolResult = (content: unknown, is_error = false) => ({
  type: 'user', uuid: 'u2', parent_tool_use_id: null,
  message: { content: [{ type: 'tool_result', tool_use_id: 't1', content, is_error }] },
})

test('어시스턴트 메시지는 글과 도구 호출로 나뉜다', () => {
  expect(toOps(assistant, 0)).toEqual([
    { op: 'add', entry: { kind: 'assistant', id: 'a1:0', text: '고치겠습니다.' } },
    { op: 'add', entry: { kind: 'tool', id: 't1', name: 'Edit', input: { file_path: 'a.ts' } } },
  ])
})

test('도구 결과는 같은 id의 도구 항목에 붙는다', () => {
  const entries = applyOps(applyOps([], toOps(assistant, 0)), toOps(toolResult('완료'), 1))
  expect(entries[1]).toEqual({ kind: 'tool', id: 't1', name: 'Edit', input: { file_path: 'a.ts' }, result: '완료', isError: false })
})

test('결과가 글 블록 배열이면 줄바꿈으로 잇는다', () => {
  const ops = toOps(toolResult([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }], true), 1)
  expect(ops).toEqual([{ op: 'result', toolId: 't1', result: 'a\nb', isError: true }])
})

test('사용자 글은 문자열과 블록 배열 모두 받는다', () => {
  expect(toOps({ type: 'user', uuid: 'u1', parent_tool_use_id: null, message: { content: '안녕' } }, 0))
    .toEqual([{ op: 'add', entry: { kind: 'user', id: 'u1', text: '안녕' } }])
  expect(toOps({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'text', text: '가' }, { type: 'text', text: '나' }] } }, 7))
    .toEqual([{ op: 'add', entry: { kind: 'user', id: 'm7', text: '가\n나' } }])
})

test('하위 에이전트 메시지와 합성 메시지의 글은 넣지 않는다', () => {
  expect(toOps({ ...assistant, parent_tool_use_id: 'x' }, 0)).toEqual([])
  expect(toOps({ type: 'user', uuid: 'u3', parent_tool_use_id: null, isSynthetic: true, message: { content: '알림' } }, 0)).toEqual([])
})

test('모양이 다른 메시지는 건너뛴다', () => {
  for (const raw of [{ type: 'system' }, { type: 'assistant', message: null }, { type: 'user', message: { content: 42 } }, { type: 'assistant', message: { content: [null, { type: 'text' }] } }]) {
    expect(toOps(raw, 0)).toEqual([])
  }
})

test('긴 결과는 RESULT_LIMIT에서 자른다', () => {
  const [op] = toOps(toolResult('가'.repeat(RESULT_LIMIT + 5)), 1)
  expect(op).toMatchObject({ op: 'result' })
  expect((op as { result: string }).result).toBe('가'.repeat(RESULT_LIMIT) + '\n… (잘림)')
})

test('applyOps는 같은 id를 교체하고 입력을 바꾸지 않는다', () => {
  const before = [{ kind: 'user' as const, id: 'u1', text: '옛' }]
  const after = applyOps(before, [{ op: 'add', entry: { kind: 'user', id: 'u1', text: '새' } }, { op: 'result', toolId: '없음', result: 'x', isError: false }])
  expect(after).toEqual([{ kind: 'user', id: 'u1', text: '새' }])
  expect(before[0].text).toBe('옛')
})

test('사용자 글의 이미지는 장수로 남긴다. 글 없이 이미지만 보낸 것도 항목이 된다', () => {
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGk=' } }
  expect(toOps({ type: 'user', uuid: 'u1', message: { role: 'user', content: [image, image, { type: 'text', text: '이 화면 봐줘' }] } }, 0)).toEqual([{ op: 'add', entry: { kind: 'user', id: 'u1', text: '이 화면 봐줘', images: 2 } }])
  expect(toOps({ type: 'user', uuid: 'u2', message: { role: 'user', content: [image] } }, 0)).toEqual([{ op: 'add', entry: { kind: 'user', id: 'u2', text: '', images: 1 } }])
})

test('/compact 같은 명령의 흔적은 사용자 글로 보이지 않는다', () => {
  const user = (content: unknown) => toOps({ type: 'user', uuid: 'u1', message: { role: 'user', content } }, 0)
  expect(user('<local-command-stdout>Compacted </local-command-stdout>')).toEqual([])
  expect(user([{ type: 'text', text: '<local-command-stderr>Error: x</local-command-stderr>' }])).toEqual([])
  expect(user('<command-name>/compact</command-name>\n<command-message>compact</command-message>')).toEqual([])
  expect(user('/compact')).toEqual([])
  expect(user('<b>이건 사용자가 쓴 글</b>')).toHaveLength(1)
})

test('압축 요약은 사용자 글 대신 알림 한 줄로 보인다', () => {
  const summary = 'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.\n\nSummary:\n1. ...'
  expect(toOps({ type: 'user', uuid: 'u1', message: { role: 'user', content: summary } }, 0)).toEqual([{ op: 'add', entry: { kind: 'note', id: 'u1', text: COMPACTED_NOTE } }])
  expect(toOps({ type: 'user', uuid: 'u2', message: { role: 'user', content: [{ type: 'text', text: summary }] } }, 0)).toEqual([{ op: 'add', entry: { kind: 'note', id: 'u2', text: COMPACTED_NOTE } }])
})

test('Claude가 보낸 이미지와 도구 결과 이미지를 순서대로 분리한다', () => {
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YQ==' } }
  const answer = { type: 'assistant', message: { content: [image, { type: 'text', text: '설명' }] } }
  const result = toolResult([{ type: 'text', text: '원본' }, image, image])
  const entries = applyOps([], [...toOps(assistant, 0), ...toOps(result, 1), ...toOps(answer, 2)])
  expect(entries[1]).toMatchObject({ kind: 'tool', result: '원본' })
  expect(entries.slice(2, 5).map((e) => e.kind === 'assistant' && e.picture)).toEqual(Array(3).fill('data:image/png;base64,YQ=='))
  expect(entries.at(-1)).toMatchObject({ kind: 'assistant', text: '설명' })
})

test('이미지 경로만 준 도구에서 미리보기 하나를 만들고 명령 로그는 제외한다', () => {
  expect(toOps(toolResult('/tmp/결과 이미지.jpg'), 1).at(-1)).toMatchObject({ op: 'add', entry: { picture: '/tmp/결과 이미지.jpg' } })
  expect(toOps(toolResult('로그\n/tmp/결과 이미지.jpg'), 1)).toHaveLength(1)
  expect(toOps(toolResult('/tmp/failed.png', true), 1)).toHaveLength(1)
})

test('다시 연 사용자 이미지도 원본 대신 세션용 참조로 그린다', () => {
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YQ==' } }
  const ops = toOps({ type: 'user', message: { content: [image] } }, 0, () => 'attachment:user')
  expect(ops[0]).toMatchObject({ entry: { kind: 'user', images: 1, previews: ['attachment:user'] } })
  expect(JSON.stringify(ops)).not.toContain('YQ==')
})
