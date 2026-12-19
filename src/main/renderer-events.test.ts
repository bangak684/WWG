import { afterEach, expect, test, vi } from 'vitest'
import type { WwgEvent } from '../shared/types'
import { rendererEvents } from './renderer-events'

function record() {
  vi.useFakeTimers()
  const events: WwgEvent[] = []
  const { send, flush } = rendererEvents(e => events.push(e))
  const delta = (key: string, text: string) => send({ type: 'delta', key, text })
  return { events, delta, send, flush }
}

afterEach(() => { vi.useRealTimers() })

test('첫 조각은 즉시 보내고 이후의 조각은 세션별로 이어서 보낸다', () => {
  const { events, delta } = record()
  delta('a', '첫')
  delta('b', '두')
  delta('a', ' 번')
  delta('b', ' 번째')
  delta('a', '째 🐈')
  expect(events).toEqual([{ type: 'delta', key: 'a', text: '첫' }])
  vi.advanceTimersByTime(16)
  expect(events.slice(1)).toEqual([
    { type: 'delta', key: 'b', text: '두 번째' },
    { type: 'delta', key: 'a', text: ' 번째 🐈' },
  ])
  vi.runAllTimers()
  delta('b', '다시')
  expect(events.at(-1)).toEqual({ type: 'delta', key: 'b', text: '다시' })
})

test('답변 확정·초기화와 세션 삭제, 열기 응답을 경계로 남은 조각을 한 번만 보낸다', () => {
  const { events, send, delta, flush } = record()
  const ops: WwgEvent = { type: 'ops', key: 'k', ops: [] }
  const patch: WwgEvent = { type: 'patch', key: 'k', patch: { streamingText: '' } }
  const gone: WwgEvent = { type: 'gone', key: 'k' }
  for (const event of [ops, patch, gone, null]) {
    events.length = 0
    delta('k', '시작')
    delta('k', '끝')
    if (event) send(event)
    else flush()
    vi.runAllTimers()
    expect(events).toEqual([
      { type: 'delta', key: 'k', text: '시작' },
      { type: 'delta', key: 'k', text: '끝' },
      ...(event ? [event] : []),
    ])
  }
})

test('4ms 간격으로 1,000개 조각을 받아도 글자 손실 없이 전송 횟수를 줄인다', () => {
  const { events, delta } = record()
  const chunks = Array.from({ length: 1000 }, (_, i) => String(i))
  for (const chunk of chunks) {
    delta('a', chunk)
    vi.advanceTimersByTime(4)
  }
  vi.runAllTimers()
  expect(events.map(e => e.type === 'delta' && e.text).join('')).toBe(chunks.join(''))
  expect(events.length).toBeLessThanOrEqual(251)
})
