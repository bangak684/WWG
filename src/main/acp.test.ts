import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { expect, test } from 'vitest'
import { applyOps, toOps } from '../shared/entries'
import { summarize } from '../shared/summarize'
import { createTranslator, modelOption, pickOption, withLibrary, withoutLibrary } from './acp'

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
  tr.result({ usage }, 'a')
  tr.update({ sessionUpdate: 'usage_update', cost: { currency: 'USD', amount: 0.1 } })
  tr.update({ sessionUpdate: 'usage_update', cost: { currency: 'USD', amount: 0.3 } })
  tr.result({ usage }, 'a')
  tr.result({ usage: { outputTokens: 1 } }, 'b')
  expect(messages[0]).toMatchObject({ type: 'result', total_cost_usd: 0, modelUsage: { a: { inputTokens: 10, outputTokens: 4, cacheReadInputTokens: 3, cacheCreationInputTokens: 2 } } })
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
  tr.result({ usage: { inputTokens: -5, outputTokens: '3' } }, 'a')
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

test('모델 고르기가 없으면 null이다', () => {
  expect(modelOption(null)).toBeNull()
  expect(modelOption({ sessionId: 's' })).toBeNull()
  expect(modelOption({ configOptions: [{ id: 'mode', category: 'mode', type: 'select', options: [] }] })).toBeNull()
})
