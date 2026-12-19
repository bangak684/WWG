import { expect, test } from 'vitest'
import { TEAM_LEVELS, teamLimit, teamRequestCount } from './desk'

test('협업 수준은 재수정 한도를 제한한다', () => {
  expect(teamLimit('quick', 2)).toBe(0)
  expect(teamLimit('standard', 2)).toBe(2)
  expect(teamLimit('standard', -1)).toBe(0)
  expect(teamLimit('thorough', 1)).toBe(1)
  expect(teamLimit('thorough', 9)).toBe(2)
  expect(TEAM_LEVELS.quick.checks).toEqual(['test'])
  expect(TEAM_LEVELS.thorough.planCheck).toBe(true)
})

test('예상 요청 수는 협업 수준과 재수정 한도에 맞춰 센다', () => {
  expect(teamRequestCount('quick', 0)).toBe(4)
  expect(teamRequestCount('quick', 2)).toBe(4)
  expect(teamRequestCount('standard', 0)).toBe(5)
  expect(teamRequestCount('standard', 1)).toBe(8)
  expect(teamRequestCount('standard', 2)).toBe(11)
  expect(teamRequestCount('thorough', 0)).toBe(6)
  expect(teamRequestCount('thorough', 2)).toBe(12)
})
