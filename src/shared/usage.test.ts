import { expect, test } from 'vitest'
import { dayKey, formatCost, formatTokens, usageDelta, usageOfResult } from './usage'

test('result 메시지에서 비용과 토큰을 모은다. 캐시 토큰은 입력에 넣는다', () => {
  const msg = {
    total_cost_usd: 0.4215,
    modelUsage: {
      'claude-opus': { inputTokens: 100, outputTokens: 40, cacheReadInputTokens: 2000, cacheCreationInputTokens: 300, costUSD: 0.4 },
      'claude-haiku': { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.0215 },
    },
  }
  expect(usageOfResult(msg)).toEqual({ costUsd: 0.4215, inputTokens: 2410, outputTokens: 45 })
})

test('비용을 알려 주지 않는 결과(ACP 에이전트)는 null이다', () => {
  expect(usageOfResult({})).toBeNull()
  expect(usageOfResult({ total_cost_usd: 'x' })).toBeNull()
  expect(usageOfResult({ total_cost_usd: 0.1 })).toEqual({ costUsd: 0.1, inputTokens: 0, outputTokens: 0 })
})

test('누적값의 차이만 센다. 누적이 줄었으면(/clear) 새 값을 그대로 센다', () => {
  const a = { costUsd: 1, inputTokens: 100, outputTokens: 10 }
  expect(usageDelta(a, { costUsd: 1.5, inputTokens: 160, outputTokens: 25 })).toEqual({ costUsd: 0.5, inputTokens: 60, outputTokens: 15 })
  expect(usageDelta(a, { costUsd: 0.2, inputTokens: 30, outputTokens: 5 })).toEqual({ costUsd: 0.2, inputTokens: 30, outputTokens: 5 })
})

test('날짜는 이 Mac의 지역 시간으로 자른다', () => {
  expect(dayKey(new Date(2026, 11, 3, 23, 59).getTime())).toBe('2026-12-03')
  expect(dayKey(new Date(2026, 0, 9, 0, 0).getTime())).toBe('2026-01-09')
})

test('비용과 토큰을 짧게 적는다', () => {
  expect([0, 0.004, 0.4215, 12.5].map(formatCost)).toEqual(['$0.00', '<$0.01', '$0.42', '$12.50'])
  expect([0, 950, 12_340, 1_250_000].map(formatTokens)).toEqual(['0', '950', '12.3k', '1.25M'])
})
