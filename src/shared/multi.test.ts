import { expect, test } from 'vitest'
import { DEFAULT_MULTI, isMultiSettings, notifies } from './multi'

test('여러 세션 설정의 모양과 범위를 본다', () => {
  expect(isMultiSettings(DEFAULT_MULTI)).toBe(true)
  expect(isMultiSettings({ ...DEFAULT_MULTI,fileCheckpoints:false })).toBe(true)
  expect(isMultiSettings({ ...DEFAULT_MULTI,fileCheckpoints:1 })).toBe(false)
  expect(isMultiSettings({ notify: 'requests', groups: false, worktree: true, archiveDays: 30 })).toBe(true)
  expect(isMultiSettings({ ...DEFAULT_MULTI, notify: 'loud' })).toBe(false)
  expect(isMultiSettings({ ...DEFAULT_MULTI, archiveDays: 0 })).toBe(false)
  expect(isMultiSettings({ ...DEFAULT_MULTI, archiveDays: 1.5 })).toBe(false)
  expect(isMultiSettings({ ...DEFAULT_MULTI, groups: 'yes' })).toBe(false)
  expect(isMultiSettings({ notify: 'all', groups: true, worktree: false })).toBe(false) // 빠진 값
  expect(isMultiSettings(null)).toBe(false)
})

test('알림 수준에 따라 알릴 일을 가른다', () => {
  expect((['request', 'done', 'error'] as const).map((k) => notifies('all', k))).toEqual([true, true, true])
  // 확인이 필요한 일만: 끝났다는 알림은 뺀다
  expect((['request', 'done', 'error'] as const).map((k) => notifies('requests', k))).toEqual([true, false, true])
  expect((['request', 'done', 'error'] as const).map((k) => notifies('off', k))).toEqual([false, false, false])
})
