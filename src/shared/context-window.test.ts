import { expect, test } from 'vitest'
import { contextLabels, contextReading, EMPTY_CONTEXT } from './context-window'
import { promptTokens, tokenSummary } from './turn-tokens'

test('컨텍스트는 반올림된 보고 비율보다 사용량과 보고된 한도를 우선한다', () => {
  const r = contextReading({ totalTokens: 123456, maxTokens: 400000, rawMaxTokens: 1000000, percentage: 12 })
  expect(r.contextPercent).toBeCloseTo(12.3456)
  expect(contextLabels(r)).toMatchObject({ counts: '123,456 / 1,000,000 토큰', percent: '12.35%', remaining: '876,544 토큰 남음' })
  expect(contextLabels(contextReading({ totalTokens: 487001, maxTokens: 400000 })).remaining).toBe('87,001 토큰 초과')
})

test('압축 기준을 임의로 쓰지 않고, 0·값 누락·거의 가득 참을 구별한다', () => {
  expect(contextReading({ totalTokens: -1, maxTokens: 1, percentage: NaN })).toEqual(EMPTY_CONTEXT)
  expect(contextLabels(contextReading({ percentage: 49 }))).toMatchObject({ counts: '', percent: '49%', remaining: '' })
  expect(contextLabels(contextReading({ totalTokens: 0, maxTokens: 0 }))).toMatchObject({ counts: '0 토큰', percent: '', remaining: '' })
  for (const [totalTokens, percent] of [[0, '0%'], [1, '<0.01%'], [399999, '>99.99%'], [400000, '100%']] as const)
    expect(contextLabels(contextReading({ totalTokens, maxTokens: 400000 })).percent).toBe(percent)
})

test('이번 요청에서 캐시는 입력에 포함하고 추론은 중복 집계하지 않는다', () => {
  const t = promptTokens({ inputTokens: 1234, outputTokens: 50, cachedReadTokens: 1000, cachedWriteTokens: 1, thoughtTokens: 30 })
  expect(t).toEqual({ inputTokens: 2235, outputTokens: 50, totalTokens: 2285, cachedTokens: 1001, thoughtTokens: 30 })
  expect(tokenSummary(t!)).toContain('합계 2,285 토큰')
  expect(promptTokens({ inputTokens: 5, outputTokens: 6, totalTokens: 14 })?.totalTokens).toBe(14)
})

test('이번 요청에 일부만 보고되면 알 수 없는 수량은 미제공 상태를 유지한다', () => {
  expect(promptTokens({ inputTokens: '4', outputTokens: -1, totalTokens: NaN })).toBeNull()
  expect(promptTokens({ used: 9000, size: 400000 })).toBeNull()
  expect(promptTokens({ outputTokens: 0 })).toEqual({ inputTokens: null, outputTokens: 0, totalTokens: null })
  expect(promptTokens({ totalTokens: 13 })).toEqual({ inputTokens: null, outputTokens: null, totalTokens: 13 })
})

test('입출력보다 작은 합계와 출력보다 큰 추론 수는 채택하지 않는다', () => {
  expect(promptTokens({ inputTokens:8, outputTokens:5, totalTokens:2, thoughtTokens:6 }))
    .toEqual({ inputTokens:8, outputTokens:5, totalTokens:13 })
  expect(promptTokens({ inputTokens:8, totalTokens:7 })).toEqual({ inputTokens:8, outputTokens:null, totalTokens:null })
  expect(promptTokens({ inputTokens:Number.MAX_SAFE_INTEGER, outputTokens:1 })).toBeNull()
})

test('새 요청에 갱신되지 않은 수치는 이전 보고임을 밝힌다', () => {
  const reading = { ...contextReading({ totalTokens: 41 }), contextReport: { at: 123000, turn: 'a' } }
  expect(contextLabels({ ...reading, turnId: 'a' }).previous).toBe(false)
  const next = contextLabels({ ...reading, turnId: 'b' })
  expect(next.previous).toBe(true)
  expect(next.title).toContain('이전 요청 보고')
})
