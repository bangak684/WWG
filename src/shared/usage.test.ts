import { expect, test } from 'vitest'
import { dayKey, formatCost, formatTokens, formatTotalCost, usageDelta, usageOfResult, NO_USAGE, totalOf } from './usage'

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

test('소수 토큰·배열·안전 범위를 넘긴 합계를 사용량으로 채택하지 않는다', () => {
  expect(usageOfResult({ modelUsage:{ m:{ inputTokens:.5, outputTokens:1e26 } } })).toBeNull()
  expect(usageOfResult({ modelUsage:[{ inputTokens:2 }] })).toBeNull()
  expect(usageOfResult({ modelUsage:{ m:{ inputTokens:Number.MAX_SAFE_INTEGER, outputTokens:5 } } })).toBeNull()
  expect(usageOfResult({ modelUsage:{ m:{ outputTokens:1.1, inputTokens:7 } }, total_cost_usd:.03 }))
    .toEqual({ costUsd:.03, inputTokens:7, outputTokens:0 })
})

test('금액 미제공과 무료를 구별하고 비용과 토큰이 모두 없을 때만 null이다', () => {
  expect(usageOfResult({})).toBeNull()
  expect(usageOfResult({ total_cost_usd: 'x' })).toBeNull()
  expect(usageOfResult({ total_cost_usd: NaN, modelUsage: {} })).toBeNull()
  expect(usageOfResult({ modelUsage: { m: { inputTokens: 10, outputTokens: 2 } } })).toEqual({ costUsd: null, inputTokens: 10, outputTokens: 2 })
  expect(usageOfResult({ total_cost_usd: 0 })).toEqual({ costUsd: 0, inputTokens: 0, outputTokens: 0 })
  expect(formatCost(null)).toBe('미제공')
  expect(usageOfResult({ total_cost_usd: 0.1 })).toEqual({ costUsd: 0.1, inputTokens: 0, outputTokens: 0 })
})

test('토큰과 비용의 누적값이 따로 초기화되어도 각각 늘어난 만큼만 센다', () => {
  const prev = { costUsd: 1, inputTokens: 100, outputTokens: 10 }
  expect(usageDelta(prev, { costUsd: 0.2, inputTokens: 120, outputTokens: 13 })).toEqual({ costUsd: 0.2, inputTokens: 20, outputTokens: 3 })
  for (const costUsd of [null, 0]) {
    const next = { costUsd, inputTokens: 30, outputTokens: 2 }
    expect(usageDelta({ ...prev, costUsd }, next)).toEqual(next)
  }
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
  expect(formatTotalCost(NO_USAGE)).toBe('$0.00')
  expect(formatTotalCost({ costUsd: null, inputTokens: 1, outputTokens: 0 })).toBe('미제공')
  expect([0, 950, 12_340, 1_250_000].map(formatTokens)).toEqual(['0', '950', '12.3k', '1.25M'])
})

test('보고서의 폴더별 합계를 더해 오늘과 이번 달 전체를 낸다', () => {
  const u = (costUsd: number) => ({ costUsd, inputTokens: costUsd * 100, outputTokens: costUsd * 10 })
  expect(totalOf({ folders: [{ id: '/a', today: u(1), month: u(5) }, { id: '/b', today: u(2), month: u(3) }], providers: [] })).toEqual({ today: u(3), month: u(8) })
  expect(totalOf({ folders: [], providers: [] })).toEqual({ today: NO_USAGE, month: NO_USAGE })
})
