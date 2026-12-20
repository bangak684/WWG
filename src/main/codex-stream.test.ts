import { afterEach, expect, test, vi } from 'vitest'
import type { MeterReading } from '../shared/turn-tokens'
import { codexStream } from './codex-stream'

function fixture() {
  vi.useFakeTimers()
  const events: MeterReading[] = []
  const stream = codexStream('s', (id, value) => {
    expect(id).toBe('s')
    events.push(value)
  })
  return { stream, events, last: () => events.at(-1)!.turnLive }
}
afterEach(() => { vi.useRealTimers() })

test('Codex 본문 수신 속도에서 첫 응답, 도구, 승인 대기와 긴 멈춤을 제외한다', () => {
  const { stream, last, events } = fixture()
  stream.pause('reasoning')
  vi.advanceTimersByTime(9000)
  stream.answer('one')
  expect(last().rate).toBeUndefined()
  vi.advanceTimersByTime(200)
  stream.answer(' two three')
  expect(last()).toMatchObject({ outputTokens: 3, rate: 10, average: 10, trend: [10] })
  stream.pause('tool')
  expect(last().rate).toBeUndefined()
  vi.advanceTimersByTime(500)
  stream.answer(' four')
  expect(last()).toMatchObject({ outputTokens: 4, average: 10 })
  expect(last().rate).toBeUndefined()
  vi.advanceTimersByTime(300)
  stream.answer(' five six seven')
  expect(last()).toMatchObject({ rate: 10, average: 10 })
  vi.advanceTimersByTime(1500)
  expect(last().phase).toBe('waiting')
  expect(last().rate).toBeUndefined()
  stream.finish({ inputTokens: 500, outputTokens: 90, thoughtTokens: 83, totalTokens: 590 })
  expect(last()).toMatchObject({ outputTokens: 90, average: 10, estimated: false, phase: 'done' })
  expect(last().averageScope).toBeUndefined()
  const n = events.length
  stream.pause('waiting')
  stream.answer('ignored')
  stream.finish()
  vi.advanceTimersByTime(5000)
  expect(events).toHaveLength(n)
})

test('한 조각이면 CLI 출력과 전체 요청 시간으로 평균만 내고 표본이 없으면 속도를 만들지 않는다', () => {
  const { stream, last } = fixture()
  vi.advanceTimersByTime(2000)
  stream.answer('OK')
  expect(last().rate).toBeUndefined()
  stream.finish({ inputTokens: 5000, outputTokens: 4, totalTokens: 5004 })
  expect(last()).toMatchObject({ outputTokens: 4, average: 2, averageScope: 'request', estimated: false })
  expect(last().rate).toBeUndefined()
  const empty = fixture()
  vi.advanceTimersByTime(3000)
  empty.stream.finish()
  expect(empty.last().average).toBeUndefined()
})

test('실제 보고가 없고 답변이 몰리면 텍스트 추정과 요청 평균을 유지한다', () => {
  const { stream, last } = fixture()
  vi.advanceTimersByTime(1000)
  stream.answer('one')
  stream.answer(' two')
  stream.answer(' three')
  stream.finish()
  expect(last()).toMatchObject({ outputTokens: 3, estimated: true, average: 3, averageScope: 'request' })
})
