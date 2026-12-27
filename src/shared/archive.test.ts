import { expect, test } from 'vitest'
import { ARCHIVE_DAYS, daysLeft, isArchived, isExpired } from './archive'

const DAY = 86_400_000

test('보관한 세션은 14일 뒤에 지운다', () => {
  expect(ARCHIVE_DAYS).toBe(14)
  expect(isExpired(0, 14 * DAY - 1)).toBe(false)
  expect(isExpired(0, 14 * DAY)).toBe(true)
})

test('남은 날은 올림해서 센다', () => {
  expect(daysLeft(0, 0)).toBe(14)
  expect(daysLeft(0, DAY + 1)).toBe(13)
  expect(daysLeft(0, 14 * DAY - 1)).toBe(1)
  expect(daysLeft(0, 20 * DAY)).toBe(0)
})

test('보관 기록의 모양을 확인한다', () => {
  const ok = { sessionId: 's', agent: 'claude', dir: '/a', title: '제목', archivedAt: 1 }
  expect(isArchived(ok)).toBe(true)
  for (const bad of [null, {}, { ...ok, sessionId: 1 }, { ...ok, archivedAt: '1' },
    { ...ok, dir: undefined }, { ...ok, sessionId:'  ' }, { ...ok, agent:'' }, { ...ok, dir:'' },
    ...[-1,0.5,NaN,Infinity,Number.MAX_SAFE_INTEGER].map(archivedAt => ({...ok,archivedAt}))]) expect(isArchived(bad)).toBe(false)
})
