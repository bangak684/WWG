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

test('네 세션의 속도 갱신이 와도 같은 프레임의 본문과 계측은 세션별로 한 번만 보낸다', () => {
  const { events, send, delta } = record()
  for (let i = 0; i < 40; i++) {
    const key = String(i % 4)
    delta(key, String.fromCharCode(65 + i % 4))
    send({ type: 'patch', key, patch: { turnLive: { outputTokens: i, estimated: true, phase: 'answer' } } })
    send({ type: 'patch', key, patch: { health: { connection: 'connected', lastSignalAt: i } } })
  }
  expect(events).toHaveLength(1)
  vi.advanceTimersByTime(16)
  expect(events).toHaveLength(9)
  for (let i = 0; i < 4; i++) {
    const own = events.filter(e => 'key' in e && e.key === String(i))
    expect(own.flatMap(e => e.type === 'delta' ? [e.text] : []).join('')).toBe(String.fromCharCode(65+i).repeat(10))
    expect(own.at(-1)).toMatchObject({ type: 'patch', patch: { turnLive: { outputTokens: i+36 }, health: { lastSignalAt: i+36 } } })
  }
})

test('새 차례와 승인 상태는 이전 통계와 섞지 않고 대기 글을 앞에 보낸다', () => {
  const { events, send, delta, flush } = record()
  delta('k', '처음')
  delta('k', '끝')
  send({ type: 'patch', key: 'k', patch: { turnUsageInterim: true } })
  send({ type: 'patch', key: 'k', patch: { state: 'requires_action' } })
  send({ type: 'patch', key: 'k', patch: { turnId: 'new', turnUsageInterim: false } })
  flush()
  expect(events.slice(1)).toMatchObject([
    { type: 'delta', text: '끝' },
    { type: 'patch', patch: { turnUsageInterim: true } },
    { type: 'patch', patch: { state: 'requires_action' } },
    { type: 'patch', patch: { turnId: 'new', turnUsageInterim: false } },
  ])
  expect(vi.getTimerCount()).toBe(0)
})
