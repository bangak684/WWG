import { expect, test } from 'vitest'
import { upgradeCompact, COMPACT_GROWTH, compactNote, compactReason, DEFAULT_COMPACT, IDLE_MIN_TOKENS, isCompactSettings, MIN_MAX_TOKENS } from './compaction'

const MIN = 60_000

test('설정은 끔(null)이거나 범위 안의 정수만 받는다', () => {
  expect(isCompactSettings(DEFAULT_COMPACT)).toBe(true)
  expect(isCompactSettings({ maxTokens: null, idleMinutes: null })).toBe(true)
  expect(isCompactSettings({ maxTokens: MIN_MAX_TOKENS, idleMinutes: 1 })).toBe(true)
  for (const bad of [null, {}, { maxTokens: MIN_MAX_TOKENS - 1, idleMinutes: 60 }, { maxTokens: 100_000.5, idleMinutes: 60 }, { maxTokens: '100000', idleMinutes: 60 }, { maxTokens: 100_000, idleMinutes: 0 }, { maxTokens: 100_000, idleMinutes: 1441 }, { maxTokens: 100_000 }]) {
    expect(isCompactSettings(bad)).toBe(false)
  }
})

test('최대 길이에 닿았으면 길이 때문에 압축한다', () => {
  const s = { maxTokens: 100_000, idleMinutes: null }
  expect(compactReason(s, { tokens: 100_000, idleMs: 0, floor: null })).toBe('length')
  expect(compactReason(s, { tokens: 99_999, idleMs: 999 * MIN, floor: null })).toBeNull()
  expect(compactReason({ maxTokens: null, idleMinutes: null }, { tokens: 900_000, idleMs: 999 * MIN, floor: null })).toBeNull()
})

test('오래 쉬었고 대화가 충분히 길 때만 캐시 때문에 압축한다', () => {
  const s = { maxTokens: null, idleMinutes: 60 }
  expect(compactReason(s, { tokens: IDLE_MIN_TOKENS, idleMs: 61 * MIN, floor: null })).toBe('idle')
  expect(compactReason(s, { tokens: IDLE_MIN_TOKENS, idleMs: 60 * MIN, floor: null })).toBeNull()
  expect(compactReason(s, { tokens: IDLE_MIN_TOKENS - 1, idleMs: 61 * MIN, floor: null })).toBeNull()
  expect(compactReason({ maxTokens: 100_000, idleMinutes: 60 }, { tokens: 120_000, idleMs: 61 * MIN, floor: null })).toBe('length')
})

test('압축 알림 글', () => {
  expect(compactNote('length', 123_400, 9_300)).toBe('최대 길이를 넘어 대화를 압축했습니다 (123.4k → 9.3k 토큰)')
  expect(compactNote('idle', 52_000, undefined)).toBe('오래 쉬어 캐시가 식어서 대화를 압축했습니다 (압축 전 52.0k 토큰)')
  expect(compactNote(null, 180_000, 20_000)).toBe('대화를 압축했습니다 (180.0k → 20.0k 토큰)')
})

test('압축한 뒤로 대화가 충분히 늘지 않았으면 다시 압축하지 않는다', () => {
  const s = { maxTokens: 50_000, idleMinutes: 60 }
  expect(compactReason(s, { tokens: 62_000, idleMs: 0, floor: 60_000 })).toBeNull()
  expect(compactReason(s, { tokens: 62_000, idleMs: 61 * MIN, floor: 60_000 })).toBeNull()
  expect(compactReason(s, { tokens: 60_000 + COMPACT_GROWTH, idleMs: 0, floor: 60_000 })).toBe('length')
  expect(compactReason(s, { tokens: 55_000, idleMs: 0, floor: 21_000 })).toBe('length')
})

test('400k 공통 기본값과 이전 기본값만 이관한다', () => {
  expect(DEFAULT_COMPACT.maxTokens).toBe(400000)
  expect(upgradeCompact({ maxTokens: 100000, idleMinutes: 60 })).toEqual(DEFAULT_COMPACT)
  for (const maxTokens of [null, 90000, 330000]) {
    const chosen = { maxTokens, idleMinutes: 60 }
    expect(upgradeCompact(chosen)).toBe(chosen)
  }
})
