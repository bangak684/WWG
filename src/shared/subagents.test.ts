import { expect, test } from 'vitest'
import { DEFAULT_SUBAGENTS, isSubagentSettings } from './subagents'

test('하위 에이전트 설정은 요청할 때만, 한 번에 3개가 기본이고 1~6의 정수만 받는다', () => {
  expect(DEFAULT_SUBAGENTS).toEqual({ mode: 'request', limit: 3, agents: {} })
  expect(isSubagentSettings(DEFAULT_SUBAGENTS)).toBe(true)
  expect(isSubagentSettings({ ...DEFAULT_SUBAGENTS, mode: 'off', limit: 1 })).toBe(true)
  expect(isSubagentSettings({ ...DEFAULT_SUBAGENTS, mode: 'active', limit: 6 })).toBe(true)
  for (const limit of [0, 7, 2.5, '3', null]) expect(isSubagentSettings({ ...DEFAULT_SUBAGENTS, limit })).toBe(false)
  expect(isSubagentSettings(null)).toBe(false)
  expect(isSubagentSettings({})).toBe(false)
  expect(isSubagentSettings({ ...DEFAULT_SUBAGENTS, mode: 'auto' })).toBe(false)
  for (const agents of [[], null, new Map()]) expect(isSubagentSettings({ ...DEFAULT_SUBAGENTS, agents })).toBe(false)
})

test('CLI별 사용 여부와 한 줄 입력을 검사하고 맡길 일은 120자까지 받는다', () => {
  const valid = (row: unknown) => isSubagentSettings({ ...DEFAULT_SUBAGENTS, agents: { codex: row } })
  expect(valid({ enabled: false, role: '', model: '' })).toBe(true)
  const row = { role: '가'.repeat(120), model: 'a/one' }
  expect(valid(row)).toBe(true)
  for (const bad of [null, {}, { ...row, enabled: 1 }, { ...row, role: 0 }, { ...row, role: row.role + '나' }, { ...row, role: '가\n나' }, { ...row, model: false }, { ...row, model: 'a\rb' }]) expect(valid(bad)).toBe(false)
})
