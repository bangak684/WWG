import { expect, test } from 'vitest'
import { applyOps, COMPACTED_NOTE, RESULT_LIMIT, toOps } from './entries'
import type { Entry, EntryOp } from './types'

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

test('기록 전체를 한 번에 열어도 같은 id 교체 순서와 앞서 도착한 도구 결과 처리가 같다', () => {
  const ops: EntryOp[] = [
    ...toOps(toolResult('미리 도착'), 0),
    ...toOps(assistant, 1),
    ...toOps(toolResult('옛 결과'), 2),
    { op: 'add', entry: { kind: 'user', id: 'u', text: '다음' } },
    ...toOps(assistant, 3),
  ]
  const live = ops.reduce<Entry[]>((entries, op) => applyOps(entries, [op]), [])
  const restored = applyOps([], ops)
  expect(restored).toEqual(live)
  expect(restored.map(e => e.id)).toEqual(['a1:0', 't1', 'u'])
  expect(restored[1]).not.toHaveProperty('result')
  const additions = [...toOps(toolResult('완료'), 4), ...toOps(toolResult('실패', true), 5)]
  const updated = applyOps(restored, additions)
  expect(updated).toEqual(applyOps([], [...ops, ...additions]))
  expect(updated[1]).toMatchObject({ result: '실패', isError: true })
  expect(updated[0]).toBe(restored[0])
  expect(restored[1]).not.toHaveProperty('result')
  expect(applyOps(restored, [{ op: 'result', toolId: '없음', result: '', isError: false }])).toBe(restored)
})

test('갈래와 새 기록에 같은 도구 id가 있으면 묶음 처리도 두 항목을 보존한다', () => {
  const tool = { kind: 'tool' as const, id: 't1', name: 'Read', input: {} }
  const before = [tool, { ...tool, name: 'Edit' }]
  const ops = Array.from({ length: 12 }, (_, i) => toOps(toolResult(String(i)), i)).flat()
  const result = applyOps(before, ops)
  expect(result).toMatchObject([{ name: 'Read', result: '11' }, { name: 'Edit', result: '11' }])
  expect(before[0]).not.toHaveProperty('result')
  expect(applyOps([tool], ops)).toEqual([result[0]])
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

test('펼치지 않은 도구에서도 마크다운·출력 경로·파일 목록을 독립된 그림으로 표시한다', () => {
  for (const [output, paths] of [
    ['완료\n![시안](<out/첫 번째.png>)\n[원본](out/two.jpg)', ['out/첫 번째.png', 'out/two.jpg']],
    ['1.0 s\nScreenshot saved to: ./build/demo.webp\n저장 위치: ./build/demo.webp', ['./build/demo.webp']],
    ['image.png\nout/plot.gif', ['image.png', 'out/plot.gif']],
    ['Saved 첫.png 두번째.webp', ['첫.png', '두번째.webp']],
    ['Saved 첫 번째.png', ['첫 번째.png']],
    ['{"path":"out/first.png","artifacts":[{"file_path":"out/last.jpeg"}]}', ['out/first.png', 'out/last.jpeg']],
    ['`screenshots/완료.png`', ['screenshots/완료.png']],
    ['{"image_path":"첫 시안.png"}', ['첫 시안.png']],
    ['![preview](out/card.webp?v=3)', ['out/card.webp?v=3']],
    ['출력 파일: 그림/표.png\n실행 시간 1초', ['그림/표.png']],
  ] as const) {
    const ops = toOps(toolResult(output), 1)
    expect(ops[0]).toMatchObject({ op: 'result', result: output })
    expect(ops.flatMap(op => op.op === 'add' && op.entry.kind === 'assistant' ? [op.entry.picture] : [])).toEqual(paths)
  }
})

test('도구의 인라인 이미지 본문은 작업 로그와 세션 정보에 복사하지 않는다', () => {
  const png = 'data:image/png;base64,' + 'YWJj'.repeat(105000)
  const refs: string[] = []
  const ops = toOps(toolResult('작업 완료\n![미리보기](' + png + ')\n[@image](' + png + ')\n끝'), 1, p => {
    refs.push(p)
    return 'attachment:' + refs.length
  })
  expect(refs.length).toBe(1)
  expect(refs[0] === png).toBe(true)
  expect(ops.at(-1)).toMatchObject({ op: 'add', entry: { kind: 'assistant', picture: 'attachment:1' } })
  expect(JSON.stringify(ops)).not.toContain('YWJj')
  expect(ops[0]).toMatchObject({ result: expect.stringContaining('끝') })
})

test('실행 로그·명령 코드·외부 파일 스킴은 그림으로 바꾸지 않는다', () => {
  for (const value of ['rm file.png', '파일이 없습니다: out/old.png', '```sh\n![테스트](skip.png)\n```',
    'javascript:boom.png', '//host/photos/x.jpg', 'file://elsewhere/x.png', 'cat ./out.png > x.txt',
    'FAILED /tmp/no.png', 'https://id:pw@example.com/x.png', '![예시](<bad.svg>)']) {
    expect(toOps(toolResult(value), 1), value).toHaveLength(1)
  }
  expect(toOps(toolResult('![실패](x.png)', true), 1)).toHaveLength(1)
})

test('명시적인 결과 이미지와 본문의 같은 파일은 하나로 보인다', () => {
  const content = [{ type: 'text', text: '![결과](out/result.png)' }, { type: 'resource_link', uri: 'out/result.png' }]
  expect(toOps(toolResult(content), 1)).toHaveLength(2)
})

test('긴 결과 목록에서도 처음 여덟 장까지 표시하고 로그는 보존한다', () => {
  const paths = Array.from({ length: 14 }, (_, i) => 'out/' + i + '.png')
  const list = paths.join('\n')
  const ops = toOps(toolResult(list), 2)
  expect(ops[0]).toMatchObject({ op: 'result', result: list })
  expect(ops.flatMap(op => op.op === 'add' && op.entry.kind === 'assistant' ? [op.entry.picture] : [])).toEqual(paths.slice(0, 8))
})

test('긴 대화의 이전 배열을 두 갈래로 다시 편집해도 ID 색인과 도구 결과가 섞이지 않는다', () => {
  const old: Entry[] = Array.from({ length: 300 }, (_, i) => ({ kind: 'note', id: 'n' + i, text: String(i) }))
  const tool: Entry = { kind: 'tool', id: 'shared', name: 'Read', input: {} }
  const base = [...old, tool, { ...tool, name: 'Edit' }]
  const left = applyOps(base, [{ op: 'add', entry: { kind: 'note', id: 'left', text: '왼쪽' } }])
  const right = applyOps(base, [{ op: 'add', entry: { kind: 'note', id: 'right', text: '오른쪽' } }])
  const result = (result: string): EntryOp => ({ op: 'result', toolId: 'shared', isError: false, result })
  const left2 = applyOps(left, [result('왼쪽 결과'), { op: 'add', entry: { kind: 'note', id: 'right', text: '분기 1' } }])
  expect(left2).toHaveLength(304)
  expect(left2.slice(300,302).every(e => e.kind === 'tool' && e.result === '왼쪽 결과')).toBe(true)
  const right2 = applyOps(right, [{ op: 'add', entry: { kind: 'assistant', id: 'shared', text: '교체' } }, result('다른 결과')])
  expect(right2[300]).toMatchObject({ kind: 'assistant', text: '교체' })
  expect(right2[301]).toMatchObject({ kind: 'tool', result: '다른 결과' })
  expect(right2[302].id).toBe('right')
  expect(left).toHaveLength(303)
  expect(base).toHaveLength(302)
  expect(tool).not.toHaveProperty('result')
  expect(applyOps(right2, [{ op: 'result', toolId: 'left', result: '', isError: false }])).toBe(right2)
})

test('겹치는 ID의 무작위 묶음 적용이 단순 순차 처리와 일치하며 이전 기록을 바꾸지 않는다', () => {
  let seed = 72
  const pick = (max: number) => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) % max
  let entries: Entry[] = Array.from({ length: 450 }, (_, i) => ({ kind: 'tool', id: String(i % 429), name: 'Edit', input: {} }))
  let reference = entries
  for (let batch = 0; batch < 60; ++batch) {
    const ops: EntryOp[] = Array.from({ length: 1 + pick(24) }, () => {
      const id = String(pick(800))
      if (pick(3) === 1) return { op: 'result', toolId: id, result: String(batch), isError: false }
      return { op: 'add', entry: pick(5) < 2 ? { kind: 'tool', id, name: 'Read', input: {} } : { kind: 'assistant', id, text: String(batch) } }
    })
    for (const o of ops) {
      if (o.op === 'add') {
        const index = reference.findIndex(e => e.id === o.entry.id)
        reference = index < 0 ? [...reference, o.entry] : reference.map((e, i) => i === index ? o.entry : e)
      } else reference = reference.map(e => e.id === o.toolId && e.kind === 'tool' ? { ...e, result: o.result, isError: o.isError } : e)
    }
    const before = Object.freeze(entries)
    entries = applyOps(entries, ops)
    expect(entries).toEqual(reference)
    expect(Object.isFrozen(before)).toBe(true)
  }
})
