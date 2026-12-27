import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { expect, test } from 'vitest'
import { applyOps, toOps } from '../shared/entries'
import { summarize } from '../shared/summarize'
import { acpEnv, createTranslator, effortOption, modelOption, pickOption, withLibrary, withoutLibrary } from './acp'

test('추론 강도는 thought_level의 식별자와 현재 값, 묶음 안의 이름을 읽는다', () => {
  const model = { id: 'model', category: 'model', type: 'select', options: [] }
  expect(effortOption({ configOptions: [model] })).toBeNull()
  const effort = { id: 'reasoning_effort', category: 'thought_level', type: 'select', currentValue: 'deep',
    options: [{ options: [{ value: 'deep', name: 'Deep' }, { value: 'bad\nline' }, { value: 'a'.repeat(33) }] }] }
  expect(effortOption({ configOptions: [model, effort] })).toEqual({
    id: 'reasoning_effort', current: 'deep', choices: [{ value: 'deep', displayName: 'Deep', description: '' }],
  })
})

// ACP 알림을 넣고, 세션 관리가 하는 것처럼 대화 항목으로 바꿔 본다
function run(updates: unknown[], live = true) {
  const messages: SDKMessage[] = []
  const tr = createTranslator((m) => messages.push(m), () => live)
  for (const u of updates) tr.update(u)
  tr.flush()
  const entries = applyOps([], messages.flatMap((m, i) => toOps(m as never, i)))
  return { messages, entries }
}

const chunk = (text: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })

test('ACP 결과는 모델별로 캐시 읽기와 쓰기를 누적하고 USD 비용은 마지막 값만 쓴다', () => {
  const messages: SDKMessage[] = []
  const tr = createTranslator((m) => messages.push(m), () => true)
  const usage = { inputTokens: 10, outputTokens: 4, cachedReadTokens: 3, cachedWriteTokens: 2, totalTokens: 19 }
  tr.update({ sessionUpdate: 'usage_update', cost: { currency: 'USD', amount: 0 } })
  tr.result({ stopReason:'end_turn', usage }, 'a')
  tr.update({ sessionUpdate: 'usage_update', cost: { currency: 'USD', amount: 0.1 } })
  tr.update({ sessionUpdate: 'usage_update', cost: { currency: 'USD', amount: 0.3 } })
  tr.result({ stopReason:'end_turn', usage }, 'a')
  tr.result({ stopReason:'end_turn', usage: { outputTokens: 1 } }, 'b')
  expect(messages[0]).toMatchObject({ type: 'result', is_error: false, total_cost_usd: 0, modelUsage: { a: { inputTokens: 10, outputTokens: 4, cacheReadInputTokens: 3, cacheCreationInputTokens: 2 } } })
  expect(messages[1]).toMatchObject({ total_cost_usd: 0.3 })
  expect(messages[2]).toMatchObject({ modelUsage: {
    a: { inputTokens: 20, outputTokens: 8, cacheReadInputTokens: 6, cacheCreationInputTokens: 4 },
    b: { inputTokens: 0, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
  } })
})

test('USD가 아닌 비용과 잘못된 사용량은 무시하고 컨텍스트는 따로 읽는다', async () => {
  const messages: SDKMessage[] = []
  const tr = createTranslator((m) => messages.push(m), () => true)
  tr.update({ sessionUpdate: 'usage_update', used: 1, size: 0, cost: { currency: 'USD', amount: NaN } })
  await expect(tr.getContextUsage()).rejects.toThrow()
  tr.update({ sessionUpdate: 'usage_update', used: 50, size: 200, cost: { currency: 'EUR', amount: 1 } })
  tr.result({ stopReason:'end_turn', usage: { inputTokens: -5, outputTokens: '3' } }, 'a')
  expect(messages[0]).not.toHaveProperty('total_cost_usd')
  expect(messages[0]).not.toHaveProperty('modelUsage')
  await expect(tr.getContextUsage()).resolves.toMatchObject({ percentage: 25, totalTokens: 50, maxTokens: 200 })
})

test('ACP 알림이 글·도구·결과 항목이 된다', () => {
  const { messages, entries } = run([
    chunk('파일을 '),
    chunk('읽겠습니다.'),
    { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read a.txt', kind: 'read', status: 'pending', rawInput: { path: 'a.txt' } },
    { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: '내용' } }] },
    { sessionUpdate: 'tool_call', toolCallId: 't2', title: 'rm -rf build', kind: 'execute' },
    { sessionUpdate: 'tool_call_update', toolCallId: 't2', status: 'failed', rawOutput: { code: 1 } },
    chunk('끝났습니다.'),
  ])
  expect(entries.map((e) => (e.kind === 'tool' ? `${e.name}(${JSON.stringify(e.input)}) => ${e.result}${e.isError ? ' [오류]' : ''}` : `${e.kind}: ${e.text}`))).toEqual([
    'assistant: 파일을 읽겠습니다.',
    'Read({"path":"a.txt"}) => 내용',
    'Bash({"description":"rm -rf build"}) => {\n  "code": 1\n} [오류]',
    'assistant: 끝났습니다.',
  ])
  // 글자 단위 조각은 실시간 표시용으로 따로 나간다
  expect(messages.filter((m) => m.type === 'stream_event')).toHaveLength(3)
})

test('지난 기록을 다시 받을 때는 사용자 글도 항목이 되고 글자 단위 조각은 내보내지 않는다', () => {
  const { messages, entries } = run([{ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '안녕' } }, chunk('안녕하세요'), { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '고마워' } }], false)
  expect(entries.map((e) => (e.kind === 'tool' ? e.name : `${e.kind}: ${e.text}`))).toEqual(['user: 안녕', 'assistant: 안녕하세요', 'user: 고마워'])
  expect(messages.some((m) => m.type === 'stream_event')).toBe(false)
})

test('계획은 오른쪽 할 일로 읽힌다', () => {
  const { entries } = run([{ sessionUpdate: 'plan', entries: [{ content: '읽기', status: 'completed' }, { content: '고치기', status: 'in_progress' }, { content: '확인', status: 'pending' }] }])
  expect(summarize(entries)).toMatchObject({ todoDone: 1, todoTotal: 3 })
})

test('승인은 이번 한 번만 고르고, 없으면 항상 허용으로 넓히지 않는다', () => {
  const options = [{ optionId: 'always', kind: 'allow_always' }, { optionId: 'once', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }]
  expect(pickOption(options, true)).toBe('once')
  expect(pickOption(options, false)).toBe('no')
  expect(pickOption([{ optionId: 'always', kind: 'allow_always' }], true)).toBeUndefined()
  expect(pickOption('틀린 모양', true)).toBeUndefined()
  for (const optionId of [null, 1, { key:'ok' }, '', '  ', 'id\n']) {
    expect(pickOption([{ optionId, kind:'allow_once' }], true)).toBeUndefined()
  }
  expect(pickOption([...options, { optionId:'once', kind:'allow_always' }], true)).toBeUndefined()
  expect(pickOption([...options, { optionId:'no', kind:'allow_once' }], false)).toBeUndefined()
})

test('라이브러리 요약은 첫 글 앞에 붙고, 지난 기록을 다시 받을 때는 떼고 보여 준다', () => {
  const sent = withLibrary('# WWG library\n- pdf (skill): PDF를 읽는다', '보고서 PDF 정리해줘')
  expect(sent).toContain('<wwg-library>')
  expect(withLibrary('', '안녕')).toBe('안녕')
  expect(withoutLibrary(sent)).toBe('보고서 PDF 정리해줘')
  const { entries } = run([{ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: sent } }, chunk('정리했습니다.')], false)
  expect(entries.map((e) => (e.kind === 'user' || e.kind === 'assistant' ? `${e.kind}: ${e.text}` : e.kind))).toEqual(['user: 보고서 PDF 정리해줘', 'assistant: 정리했습니다.'])
})

test('세션 설정에서 모델 고르기를 읽고, 묶음으로 온 선택지는 편다', () => {
  const flat = { sessionId: 's', configOptions: [
    { id: 'mode', category: 'mode', type: 'select', currentValue: 'build', options: [{ value: 'build', name: 'Build' }] },
    { id: 'model', category: 'model', type: 'select', currentValue: 'opencode-go/kimi', options: [{ value: 'opencode-go/kimi', name: 'opencode-go/Kimi', description: '설명' }, { value: 'openai/gpt', name: 'openai/GPT' }, { name: '값 없음' }] },
  ] }
  expect(modelOption(flat)).toEqual({ id: 'model', current: 'opencode-go/kimi', choices: [{ value: 'opencode-go/kimi', displayName: 'opencode-go/Kimi', description: '설명' }, { value: 'openai/gpt', displayName: 'openai/GPT', description: '' }] })
  const grouped = { configOptions: [{ id: 'm', category: 'model', type: 'select', currentValue: 'b', options: [{ group: 'g1', name: '묶음', options: [{ value: 'a', name: 'A' }, { value: 'b', name: 'B' }] }] }] }
  expect(modelOption(grouped)?.choices.map((c) => c.value)).toEqual(['a', 'b'])
})

test('dsh에서 같은 모델을 선택해도 공급자 표시와 실제 ACP 값은 각각 유지된다', () => {
  const group = (id: string) => ({ group: id, options: [{ value: JSON.stringify([id, 'deepseek-v4-pro']), name: 'DeepSeek V4 Pro' }] })
  const options = [group('deepseek-official'), group('opencode-go'), group('other')]
  const currentValue = options[1].options[0].value
  const select = { id: 'model', category: 'model', type: 'select', currentValue, options }
  const result = modelOption({ configOptions: [select] })
  expect(result?.current).toBe(currentValue)
  expect(result?.choices.map(c => c.value)).toEqual(options.map(g => g.options[0].value))
  expect(result?.choices.map(c => c.displayName)).toEqual(['DeepSeek 공식 · DeepSeek V4 Pro', 'OpenCode Go · DeepSeek V4 Pro', 'DeepSeek V4 Pro'])
  const effort = { ...select, category: 'thought_level', options: [{ group: 'opencode-go', options: [{ name: 'High', value: 'high' }] }] }
  expect(effortOption({ configOptions: [effort] })?.choices[0].displayName).toBe('High')
})

test('모델 고르기가 없으면 null이다', () => {
  expect(modelOption(null)).toBeNull()
  expect(modelOption({ sessionId: 's' })).toBeNull()
  expect(modelOption({ configOptions: [{ id: 'mode', category: 'mode', type: 'select', options: [] }] })).toBeNull()
})

test('ACP 사진과 앞뒤 텍스트를 실시간과 지난 기록에서 같은 순서로 읽는다', () => {
  const image = { type: 'image', mimeType: 'image/jpeg', data: 'YQ==' }
  for (const live of [true, false]) {
    const { entries } = run([chunk('앞'), { sessionUpdate: 'agent_message_chunk', content: image }, chunk('뒤')], live)
    expect(entries).toMatchObject([{ text: '앞' }, { picture: 'data:image/jpeg;base64,YQ==' }, { text: '뒤' }])
  }
})

test('ACP 도구 content와 rawOutput의 이미지가 텍스트로 중복 노출되지 않는다', () => {
  const image = { type: 'image', mimeType: 'image/gif', data: 'YQ==' }
  const text = { type: 'text', text: '스크린샷' }
  for (const content of [undefined, [text, image].map((part) => ({ type: 'content', content: part }))]) {
    const { entries } = run([
      { sessionUpdate: 'tool_call', toolCallId: 'pic', kind: 'read', status: 'in_progress' },
      { sessionUpdate: 'tool_call_update', toolCallId: 'pic', status: 'completed', content, rawOutput: { content: [text, image] } },
    ])
    expect(entries).toMatchObject([{ kind: 'tool', result: '스크린샷' }, { picture: 'data:image/gif;base64,YQ==' }])
  }
})

test('Codex ACP 400k 설정은 해당 프로세스에만 전달하고 기존 옵션을 유지한다', () => {
  const def = { id: 'codex', name: 'Codex', command: 'npx', args: ['-y', '@agentclientprotocol/codex-acp@2.15.0'] }
  const env = { CODEX_CONFIG: '{"other":true}' }
  expect(JSON.parse(acpEnv(def, env, 400000).CODEX_CONFIG!)).toEqual({ other: true, model_auto_compact_token_limit: 400000 })
  expect(acpEnv(def, env, null)).toBe(env)
  expect(acpEnv({ ...def, id: 'other' }, env, 400000)).toBe(env)
  expect(env.CODEX_CONFIG).toBe('{"other":true}')
})

test('다시 연 대화에 사용자의 이미지와 설명을 한 메시지로 복원하며 되울림은 무시한다', () => {
  const image = { sessionUpdate: 'user_message_chunk', content: { type: 'image', mimeType: 'image/png', data: 'aGk=' } }
  const text = { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '비교' } }
  const { entries } = run([image, text, image, chunk('확인'), image], false)
  expect(entries).toMatchObject([
    { kind: 'user', images: 2, text: '비교' },
    { kind: 'assistant', text: '확인' },
    { kind: 'user', images: 1, text: '' },
  ])
  expect(run([image, text]).entries).toEqual([])
})

test('실시간과 지난 대화에서 별도로 보낸 웹·파일 링크와 도구 결과를 보존한다', () => {
  const web = { type: 'resource_link', uri: 'https://example.org/item?q=1&b=2', name: '웹 문서' }
  const file = { type: 'resource_link', uri: 'file:///tmp/내 문서.txt', name: '기록' }
  const block = (content: unknown) => ({ sessionUpdate: 'agent_message_chunk', content })
  for (const live of [true, false]) {
    const { entries } = run([chunk('결과'), block(web), block(file), block({ type: 'resource_link', uri: 'javascript:bad' }), chunk('끝')], live)
    expect(entries.map(e => e.kind === 'assistant' && e.text)).toEqual([
      '결과', '[웹 문서](<https://example.org/item?q=1&amp;b=2>)', '[기록](<file:///tmp/내 문서.txt>)', '끝',
    ])
    const tool = run([{ sessionUpdate: 'tool_call', toolCallId: 't', title: '링크', status: 'completed', content: [{ type: 'content', content: file }] }], live)
    expect(tool.entries.at(-1)).toMatchObject({ kind: 'assistant', text: '[기록](<file:///tmp/내 문서.txt>)' })
  }
})

const replayText = (text: string) => ({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text } })

test('Codex가 링크로 되돌려 준 이미지를 글과 목표에서 빼고 미리보기로 복원한다', () => {
  const png = 'data:image/png;base64,' + 'YQAA'.repeat(32768)
  const jpg = 'data:image/jpeg;base64,YQ=='
  const parts = [replayText('두 장 비교'), replayText('[@image](' + png + ')'), replayText('[@image](' + jpg + ')')]
  const { messages } = run([...parts, chunk('확인')], false)
  const saved: string[] = []
  const keep = (data: string) => 'ref:' + saved.push(data)
  const entries = applyOps([], messages.flatMap((m, i) => toOps(m as never, i, keep)))
  expect(saved).toEqual([png, jpg])
  expect(entries).toMatchObject([
    { kind: 'user', text: '두 장 비교', images: 2, previews: ['ref:1', 'ref:2'] },
    { kind: 'assistant', text: '확인' },
  ])
  expect(summarize(entries).goal).toBe('두 장 비교')
  expect(JSON.stringify(entries)).not.toContain('base64,')
  expect(run(parts).entries).toEqual([])
})

test('이미지 링크가 나뉘어도 설명과 일반 링크는 보존하고 손상된 이미지 본문은 노출하지 않는다', () => {
  const web = '[@image](https://example.org/a.png)'
  const { messages } = run([
    replayText('앞[@im'), replayText('age](data:image/webp;base64,YQ==)뒤 ' + web), chunk('네'),
    replayText('[@image](data:image/png;base64,@@@)'), chunk('네'),
    replayText('[@image](data:image/gif;base64,YQ==)'),
  ], false)
  const entries = applyOps([], messages.flatMap((m, i) => toOps(m as never, i, () => 'stored')))
  expect(entries.filter(e => e.kind === 'user')).toEqual([
    expect.objectContaining({ text: '앞뒤 ' + web, images: 1, previews: ['stored'] }),
    { kind: 'user', id: expect.any(String), text: '', images: 1 },
    expect.objectContaining({ text: '', images: 1, previews: ['stored'] }),
  ])
})

test('도구가 끝나면 승인용 임시 기록을 버리고 결과와 승인 이유를 대화에 남긴다', () => {
  for (const status of ['completed', 'failed']) {
    const messages: SDKMessage[] = []
    const tr = createTranslator(m => messages.push(m), () => true)
    tr.update({ sessionUpdate: 'tool_call', toolCallId: 't', kind: 'read', status: 'pending', rawInput: { path: 'a' } })
    expect(tr.call('t').rawInput).toEqual({ path: 'a' })
    tr.note('t', '승인됨')
    tr.update({ sessionUpdate: 'tool_call_update', toolCallId: 't', status, rawOutput: '결과' })
    expect(tr.call('t')).toEqual({})
    tr.update({ sessionUpdate: 'tool_call', toolCallId: 't', kind: 'read', status, rawOutput: '다음' })
    const results = messages.flatMap((m, i) => toOps(m as never, i)).filter(o => o.op === 'result')
    expect(results.map(r => r.result)).toEqual(['[승인됨]\n결과', '다음'])
  }
})

test('한글 설명에 링크 이미지와 일반 첨부가 섞여도 미리보기 순서를 유지한다', () => {
  const link = (data: string) => '[@image](data:image/png;base64,' + data + ')'
  const { messages } = run([
    replayText('사진 비교\n'), replayText(link('YQ==')), replayText('두 번째' + link('Yg==')),
    { sessionUpdate: 'user_message_chunk', content: { type: 'image', mimeType: 'image/jpeg', data: 'Yw==' } },
    replayText(link('ZA==')), replayText(' 마지막'),
  ], false)
  const refs: string[] = []
  const entries = applyOps([], messages.flatMap((m, i) => toOps(m as never, i, data => 'ref:' + refs.push(data))))
  expect(entries).toMatchObject([{ kind: 'user', text: '사진 비교\n두 번째 마지막', images: 4 }])
  expect(refs).toEqual(['data:image/png;base64,YQ==', 'data:image/png;base64,Yg==', 'data:image/jpeg;base64,Yw==', 'data:image/png;base64,ZA=='])
})

test('복원된 Codex 명령 뒤의 추가 알림이 도구 이름·입력·결과를 지우거나 임시 저장소를 다시 만들지 않는다', () => {
  const messages: SDKMessage[] = []
  const tr = createTranslator(m => messages.push(m), () => false)
  const toolCallId = 'restored'
  const input = { command: 'echo test' }
  tr.update({ sessionUpdate: 'tool_call', toolCallId, kind: 'execute', status: 'completed', rawInput: input, rawOutput: 'test' })
  // codex-acp는 완료 알림 다음에 같은 ID로 메타데이터만 한 번 더 보낼 수 있다.
  tr.update({ sessionUpdate: 'tool_call_update', toolCallId, _meta: { done: true } })
  expect(tr.call(toolCallId)).toEqual({})
  const entries = () => applyOps([], messages.flatMap((m, i) => toOps(m as never, i)))
  expect(entries()).toMatchObject([{ kind: 'tool', name: 'Bash', input, result: 'test' }])
  tr.update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', rawOutput: 'test 2' })
  tr.update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' })
  expect(entries()).toMatchObject([{ kind: 'tool', name: 'Bash', input, result: 'test 2' }])
  expect(tr.call(toolCallId)).toEqual({})
})

test('도구의 정상 실행과 복원 양쪽에서 결과 이미지를 일반 로그와 분리한다', () => {
  const base = { sessionUpdate: 'tool_call', toolCallId: 'read-img', status: 'completed' }
  for (const live of [true, false]) {
    for (const extra of [
      { kind: 'read', rawInput: { path: 'out/card.png' }, rawOutput: 'viewed' },
      { kind: 'other', title: 'view_image', rawInput: { file_path: 'out/card.png' }, rawOutput: 'ok' },
      { kind: 'execute', content: [{ type: 'content', content: { type: 'text', text: '캡처 성공' } }], rawOutput: { output_path: 'out/card.png' } },
      { kind: 'other', rawOutput: { type: 'image', path: 'out/card.png' } },
      { kind: 'other', rawOutput: { result: { content: [{ type: 'image_url', image_url: { url: 'out/card.png' } }] } } },
      { kind: 'other', rawOutput: { content: [{ type: 'text', text: '![카드](out/card.png)' }] } },
      { kind: 'execute', rawOutput: { stdout: 'Screenshot saved to: out/card.png\nOK', stderr: '' } },
    ]) {
      const { entries } = run([{ ...base, ...extra }, { ...base, toolCallId: 'next', kind: 'execute', rawOutput: '끝' }], live)
      expect(entries.map(e => e.kind)).toEqual(['tool', 'assistant', 'tool'])
      expect(entries[1]).toMatchObject({ picture: 'out/card.png' })
    }
    for (const status of ['failed', 'completed']) {
      const { entries } = run([{ ...base, kind: status === 'failed' ? 'read' : 'delete', status,
        rawInput: { path: 'private.png' }, rawOutput: 'no image' }], live)
      expect(entries).toHaveLength(1)
    }
  }
})

test('읽기 도구가 별도 이미지 블록을 주면 입력 경로를 하나 더 만들지 않는다', () => {
  const pic = { type: 'image', mimeType: 'image/png', data: 'YWJj' }
  const { entries } = run([{ sessionUpdate: 'tool_call', toolCallId: 't', kind: 'read', status: 'completed',
    rawInput: { path: 'out/image.png' }, content: [{ type: 'content', content: pic }], rawOutput: { content: [pic] } }])
  expect(entries).toHaveLength(2)
  expect(entries[1]).toMatchObject({ picture: 'data:image/png;base64,YWJj' })
})

test('별도 성공 문구가 있어도 원본 응답에만 있는 그림을 놓치지 않는다', () => {
  for (const live of [true, false]) {
    for (const rawOutput of ['out/card.png', '저장 위치: out/card.png', '{"output_path":"out/card.png"}']) {
      const { entries } = run([{ sessionUpdate: 'tool_call', toolCallId: 't', kind: 'execute', status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: '렌더링 성공' } }], rawOutput }], live)
      expect(entries).toMatchObject([{ kind: 'tool', result: '렌더링 성공' }, { picture: 'out/card.png' }])
    }
  }
})

test('이미지 읽기 도구가 실제 그림을 글로 반환하면 입력 파일 미리보기와 중복되지 않는다', () => {
  for (const live of [true, false]) {
    const message = '![실제 결과](data:image/png;base64,YWJj)'
    for (const output of [{ rawOutput: message }, { content: [{ type: 'content', content: { type: 'text', text: message } }] }]) {
      const { entries } = run([{ sessionUpdate: 'tool_call', toolCallId: 't', kind: 'read', status: 'completed',
        rawInput: { path: 'out/card.png' }, ...output }], live)
      expect(entries).toMatchObject([{ kind: 'tool' }, { picture: 'data:image/png;base64,YWJj' }])
    }
  }
})

test('최종 수치가 빠지면 마지막 요청 보고만 사용하고 컨텍스트와 이전 차례는 제외한다', () => {
  const out: SDKMessage[] = []
  const tr = createTranslator(msg => out.push(msg), () => true)
  for (const outputTokens of [3,8]) tr.update({sessionUpdate:'usage_update',used:9999,turnUsage:{inputTokens:4,outputTokens}})
  tr.result({ stopReason:'end_turn' },'a')
  tr.update({sessionUpdate:'usage_update',used:6000,size:9000})
  tr.result({ stopReason:'end_turn' },'a')
  for (const msg of out) expect(msg).toMatchObject({modelUsage:{a:{inputTokens:4,outputTokens:8}}})
})

test.each([{ inputTokens:0, outputTokens:0 }, { totalTokens:0 }])('같은 요청의 빈 보고가 앞선 토큰 수치를 지우거나 다음 요청에 넘어가지 않는다 · %j', counts => {
  const out: SDKMessage[] = [], readings:unknown[] = []
  const tr = createTranslator(msg => out.push(msg), () => true, undefined, (usage, interim) => readings.push([usage, !!interim]))
  tr.update({ sessionUpdate:'usage_update', turnUsage:{ inputTokens:4, cachedReadTokens:3, outputTokens:8 } })
  tr.update({ sessionUpdate:'usage_update', turnUsage:counts, used:100, size:200, cost:{ currency:'USD', amount:0 } })
  tr.result({ stopReason:'end_turn', usage:counts },'a')
  expect(readings).toEqual([[{ inputTokens:7, cachedTokens:3, outputTokens:8, totalTokens:15 }, true]])
  expect(tr.currentContext()?.totalTokens).toBe(100)
  expect(out[0]).toMatchObject({ total_cost_usd:0, modelUsage:{ a:{ inputTokens:4, cacheReadInputTokens:3, outputTokens:8 } } })
  tr.result({ stopReason:'end_turn', usage:{ inputTokens:0, outputTokens:0 } },'a')
  expect(readings.at(-1)).toEqual([{ inputTokens:0, outputTokens:0, totalTokens:0 }, false])
  expect(out[1]).toMatchObject({ modelUsage:{ a:{ inputTokens:4, cacheReadInputTokens:3, outputTokens:8 } } })
})

test('최종 토큰 합계만 받으면 같은 요청의 총량이 맞을 때에만 입력과 출력 세부값을 유지한다', () => {
  const out: SDKMessage[] = [], readings:unknown[] = []
  const tr = createTranslator(msg => out.push(msg), () => true, undefined, (usage, interim) => readings.push([usage, !!interim]))
  const usage = { inputTokens:4, cachedReadTokens:3, outputTokens:8, thoughtTokens:5 }
  tr.update({ sessionUpdate:'usage_update', turnUsage:usage })
  tr.result({ stopReason:'end_turn', usage:{ totalTokens:15 } }, 'a')
  expect(out[0]).toMatchObject({ modelUsage:{ a:{ inputTokens:4, cacheReadInputTokens:3, outputTokens:8 } } })
  expect(readings.at(-1)).toEqual([{ inputTokens:7, cachedTokens:3, outputTokens:8, totalTokens:15, thoughtTokens:5 }, false])
  tr.update({ sessionUpdate:'usage_update', turnUsage:usage })
  tr.result({ stopReason:'end_turn', usage:{ totalTokens:20 } }, 'a')
  expect(readings.at(-1)).toEqual([{ inputTokens:null, outputTokens:null, totalTokens:20 }, false])
  expect(out[1]).toMatchObject({ modelUsage:{ a:{ inputTokens:4, outputTokens:8 } } })
})

test('모델 옵션에서 category를 생략한 경우와 이전 모델 목록이 함께 온 경우를 구별한다',()=>{
  const old = {currentModelId:'z',availableModels:[{modelId:'z'},{name:'not an id'},null]}
  expect(modelOption({models:old})?.choices.map(c=>c.value)).toEqual(['z'])
  const config = {id:'model',type:'select',currentValue:'a',options:[{value:'a'}]}
  expect(modelOption({models:old,configOptions:[config]})?.current).toBe('a')
  expect(modelOption({configOptions:[{...config,category:'mode'}]})).toBeNull()
})
test('카탈로그 호환 환경은 해당 명령에만 적용한다',()=>{
  const def={id:'vtcode',name:'VT Code',command:'/opt/homebrew/bin/vtcode',args:['acp']}
  const env = {PATH:'/bin'}
  expect(acpEnv(def,env)).toMatchObject({VT_ACP_ENABLED:'1',VT_ACP_ZED_ENABLED:'1'})
  expect(acpEnv({...def,args:['other']},env)).toEqual({PATH:'/bin'})
  expect(acpEnv({...def,command:'gjc'},env)).toMatchObject({GJC_ACP_PERMISSION_MODE:'prompt'})
})

test.each([
  ['max_tokens', '출력 토큰'], ['max_turn_requests', '요청 횟수'], ['refusal', '거절'],
  ['cancelled', '중단'], ['unknown', '정상 종료'], [undefined, '정상 종료'],
])('ACP 중단 신호 %s 뒤에는 부분 출력과 사용량은 남기고 성공 처리하지 않는다', (stopReason, problem) => {
  const out: SDKMessage[] = []
  const tr = createTranslator(m => out.push(m), () => false)
  tr.update(chunk('여기까지'))
  tr.result({ stopReason, usage:{ outputTokens:5 } }, 'local')
  expect(out[0]).toMatchObject({ type:'assistant', message:{ content:[{ type:'text', text:'여기까지' }] } })
  expect(out[1]).toMatchObject({ is_error:true, errors:[expect.stringContaining(problem!)], modelUsage:{ local:{ outputTokens:5 } } })
})

test('ACP에서 같은 화자의 새 messageId를 구분하고 조각만 합친다', () => {
  const { entries } = run([
    { ...chunk('앞'), messageId:'a' }, { ...chunk('말'), messageId:'a' },
    { ...chunk('뒷말'), messageId:'b' },
    { ...chunk('첫 질문'), messageId:'u', sessionUpdate:'user_message_chunk' },
    { ...chunk('다음 질문'), messageId:'v', sessionUpdate:'user_message_chunk' },
  ], false)
  expect(entries.map(e => 'text' in e ? e.text : '')).toEqual(['앞말','뒷말','첫 질문','다음 질문'])
})

test('이중 라이브러리 지시를 숨기고 사용자가 본문에 넣은 예시, 코드의 들여쓰기를 보존한다', () => {
  const body = '    x = 3\n예시 <wwg-library>글</wwg-library>'
  const submitted = withLibrary('첫 지시', withLibrary('자료\n</wwg-library>\n\n추가', body))
  expect(withoutLibrary(submitted)).toBe(body)
  expect(withoutLibrary(body)).toBe(body)
  expect(withoutLibrary(withLibrary('보고 단계', '').trimEnd())).toBe('')
})

test('ACP 공지는 텍스트를 분할하거나 요청의 성공 판정을 바꾸지 않는다', () => {
  const out: SDKMessage[] = []
  const tr = createTranslator(m => out.push(m), () => true)
  tr.update(chunk('원래'))
  tr.update({ sessionUpdate:'notice', title:'보조 기능', description:'안내', severity:'error' })
  tr.update({ sessionUpdate:'notice', title:'  ', severity:'info' })
  tr.update(chunk(' 답변'))
  tr.result({ stopReason:'end_turn' }, 'a')
  expect(out.filter(m => m.type === 'system')).toMatchObject([{ subtype:'acp_notice', text:'보조 기능 · 안내' }])
  expect(out.filter(m => m.type === 'assistant')).toMatchObject([{ message:{ content:[{ text:'원래 답변' }] } }])
  expect(out.at(-1)).toMatchObject({ is_error:false })
})

test('조사로 시작하는 dsh acp에만 읽기 전용 프로필을 적용하고 다른 세션 설정을 유지한다', () => {
  const def = { id:'deepseek',command:'/opt/bin/dsh',args:['acp','--patch','local.yml'],name:'DeepSeek' }
  const env = { PATH:'/bin',DSH_PERMISSION_MODE:'danger-full-access' }
  expect(acpEnv(def,env,null,true)).toEqual({ PATH:'/bin',DSH_PERMISSION_MODE:'read-only' })
  expect(acpEnv(def,env)).toBe(env)
  expect(acpEnv({ ...def,command:'other' },env,null,true)).toBe(env)
  expect(acpEnv({ ...def,args:['tui'] },env,null,true)).toBe(env)
  expect(acpEnv({ ...def,id:'custom' },env,null,true)).toBe(env)
  expect(env.DSH_PERMISSION_MODE).toBe('danger-full-access')
})

test('DeepSeek 첫 사용자 요청 구분자는 제목과 복원 메시지에서만 빼고 원문은 보존한다',()=>{
  for(const body of ['사용자 요청\n원문','  둘 이상의 파일을 조사해 줘','\n\n줄바꿈을 지켜 줘','예시 </wwg-library>\n사용자 요청\n내용']) {
    const wire = withLibrary('리드 역할',body,true)
    expect(wire).toContain('</wwg-library>\n사용자 요청\n'+body)
    expect(withoutLibrary(wire)).toBe(body)
    expect(withoutLibrary(withLibrary('도구 설명', wire))).toBe(body)
    expect(withoutLibrary(withLibrary('기존 도구 설명',body))).toBe(body)
  }
})

function dshResult(title: string, rawInput: Record<string, unknown>, text: string, live = true, status = 'completed') {
  const { entries } = run([
    { sessionUpdate: 'tool_call', toolCallId: 'dsh', kind: 'other', title, status: 'in_progress', rawInput },
    { sessionUpdate: 'tool_call_update', toolCallId: 'dsh', status, content: [{ type: 'content', content: { type: 'text', text } }] },
  ], live)
  return entries.filter(e => e.kind === 'assistant')
}

test('DeepSeek가 읽은 Markdown 그림을 해당 문서 폴더에 연결하고 원래 도구 로그는 유지한다', () => {
  const body = '![첫 장](../assets/one.webp)\n![표지](<images/내 사진.png>)\n[원본](https://example.org/top.jpg)\n![절대](/tmp/d.png)'
  for (const live of [true, false]) {
    for (const [name, input] of [
      ['read', { file_path: 'guide/section/card.md' }],
      ['bash', { command: "grep -n '제목' guide/section/card.md | head -5; sed -n '1,80p' guide/section/card.md" }],
      ['bash', { command: "cd guide && cat 'section/card.md' | head -40" }],
      ['bash', { command: 'cat "section/한 글.md"', cwd: 'guide' }],
    ] as const) {
      const pictures = dshResult(name, input, body, live)
      expect(pictures.map(p => p.picture)).toEqual([
        'guide/section/../assets/one.webp', 'guide/section/images/내 사진.png', 'https://example.org/top.jpg', '/tmp/d.png',
      ])
      expect(pictures.every(p => !p.pictureFallbacks)).toBe(true)
    }
  }
})

test('DeepSeek의 한 명령에 여러 문서가 포함되면 해당 문서 폴더만 순서대로 후보로 남긴다', () => {
  const command = 'cat README.md; echo ====; ls assets; cat docs/ko/guide.md | head -150'
  const body = Array.from({ length: 9 }, (_, i) => '![예시](images/' + i + '.png)').join('\n')
  const pictures = dshResult('bash', { command }, body)
  expect(pictures).toHaveLength(9)
  expect(pictures.at(-1)).toMatchObject({ picture: 'images/8.png', pictureFallbacks: ['docs/ko/images/8.png'] })
  expect(dshResult('bash', { command }, body, true, 'failed')).toEqual([])
  expect(dshResult('bash', { command: 'echo docs/ko/guide.md' }, '![그림](images/example.jpg)')).toMatchObject([{ picture: 'images/example.jpg' }])
  expect(dshResult('bash', { command }, '~~~\n![예제](x.png)\n~~~')).toEqual([])
})

test('DeepSeek web_fetch 결과의 상대 주소와 확장자 없는 CDN 이미지는 최종 웹 주소를 기준으로 처리한다', () => {
  const text = ['Fetched https://example.org/guide/ko/page (HTTP 200)', '',
    '![그림](../photos/one.jpg)', '![루트](/assets/two.png)', '![사진](//cdn.example.org/item?id=1&amp;size=2)',
    '[일반](intro)', '![파일](file:///private/temp.png)', '![제외](javascript:bad.png)', '![제외](https://u:p@example.org/a.jpg)',
    '![원본](https://example.org/guide/photos/one.jpg)', '![인라인](data:image/png;base64,YQ==)'].join('\n')
  for (const live of [true, false]) {
    const pictures = dshResult('web_fetch', { url: 'https://example.org/from' }, text, live)
    expect(pictures.map(p => p.picture)).toEqual(['data:image/png;base64,YQ==', 'https://example.org/guide/photos/one.jpg',
      'https://example.org/assets/two.png', 'https://cdn.example.org/item?id=1&size=2'])
    expect(dshResult('web_fetch', { url: 'https://example.org/page' }, '![그림](out/a.png)', live)).toMatchObject([{ picture: 'https://example.org/out/a.png' }])
    expect(dshResult('web_fetch', {}, '![이미지](/tmp/photo.jpg)', live)).toEqual([])
  }
})

test('DeepSeek present 성공 결과에서만 실제로 전달한 이미지 목록을 뽑는다', () => {
  const text = 'Presented /tmp/첫 시안.png\nPresented /tmp/보고서.pdf\nPresented /tmp/out.jpeg'
  expect(dshResult('present', {}, text).map(p => p.picture)).toEqual(['/tmp/첫 시안.png', '/tmp/out.jpeg'])
  expect(dshResult('present', {}, text, true, 'failed')).toEqual([])
  expect(dshResult('bash', {}, text)).toEqual([])
})

test('DeepSeek가 read_image에서 보낸 원본을 우선하고 같은 파일 경로는 예비로만 남긴다', () => {
  const start = { sessionUpdate:'tool_call', toolCallId:'img', kind:'other', title:'read_image',
    status:'in_progress', rawInput: { file_path:'assets/card.png' } }
  const result = (data: string) => ({ sessionUpdate:'tool_call_update', toolCallId:'img', status:'completed',
    content:[{ type:'content', content:{ type:'image', data, mimeType:'image/png' } }] })
  expect(run([start, result('YQ==')]).entries).toMatchObject([
    { kind:'tool' }, { picture:'data:image/png;base64,YQ==', pictureFallbacks:['assets/card.png'] },
  ])
  expect(run([start, result('**')]).entries).toMatchObject([{ kind:'tool' }, { picture:'assets/card.png' }])
})

test('web_fetch가 들여 쓴 이미지 목록은 표시하되 예시 코드와 일반 도구 로그는 제외한다', () => {
  const text = Array.from({length:10}, (_, i) => '    ![사진](/photo/' + i + '.png)').join('\n') +
    '\n~~~\n![코드](/code.jpg)\n~~~'
  expect(dshResult('web_fetch', { url:'https://example.org/story' }, text)).toHaveLength(10)
  expect(dshResult('bash', {}, text)).toEqual([])
})
