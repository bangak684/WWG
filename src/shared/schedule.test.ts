import { expect, test } from 'vitest'
import { describeRepeat, formatWhen, nextRunAfter } from './schedule'

const at = (d: number, h: number, m: number) => new Date(2026, 11, d, h, m).getTime()

test('매일: 오늘 그 시각이 남았으면 오늘, 지났으면 내일', () => {
  expect(nextRunAfter({ kind: 'daily', time: '09:00' }, at(13, 8, 59))).toBe(at(13, 9, 0))
  expect(nextRunAfter({ kind: 'daily', time: '09:00' }, at(13, 9, 0))).toBe(at(14, 9, 0))
  expect(nextRunAfter({ kind: 'daily', time: '00:30' }, at(31, 23, 0))).toBe(new Date(2027, 0, 1, 0, 30).getTime())
})

test('간격과 한 번', () => {
  expect(nextRunAfter({ kind: 'interval', minutes: 30 }, at(13, 9, 0))).toBe(at(13, 9, 30))
  expect(nextRunAfter({ kind: 'once', at: at(14, 9, 0) }, at(13, 9, 0))).toBe(at(14, 9, 0))
  expect(nextRunAfter({ kind: 'once', at: at(13, 9, 0) }, at(13, 9, 0))).toBeNull()
})

test('사람이 읽는 설명', () => {
  expect(describeRepeat({ kind: 'daily', time: '07:05' })).toBe('매일 07:05')
  expect(describeRepeat({ kind: 'interval', minutes: 120 })).toBe('2시간마다')
  expect(describeRepeat({ kind: 'interval', minutes: 45 })).toBe('45분마다')
  expect(describeRepeat({ kind: 'once', at: at(14, 9, 5) })).toBe('한 번 12/14 09:05')
  expect(formatWhen(at(3, 18, 0))).toBe('12/3 18:00')
})
