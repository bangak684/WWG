import { expect, test, vi } from 'vitest'
import { dshOverlay, dshStream, dshTokens } from './dsh-stream'
import type { MeterReading } from '../shared/turn-tokens'

test('실제 dsh acp 실행에만 계측 플러그인을 붙인다', () => {
  const def = { id: 'deepseek', command: '/bin/dsh', args: ['acp'], name: 'DeepSeek' }
  expect(dshOverlay(def)).toMatch(/dsh-meter\/patch.json$/)
  expect(dshOverlay({ ...def, id: 'other' })).toBeUndefined()
  expect(dshOverlay({ ...def, command: 'custom' })).toBeUndefined()
  expect(dshOverlay({ ...def, args: ['tui'] })).toBeUndefined()
})

test('캐시와 추론 중복을 제거하고 손상된 측정값은 제외한다', () => {
  expect(dshTokens({ inputTokens: 100, outputTokens: 20, totalTokens: 120, cacheReadTokens: 50, reasoningTokens: 11 }))
    .toEqual({ inputTokens: 100, outputTokens: 20, totalTokens: 120, cachedTokens: 50, thoughtTokens: 11 })
  expect(dshTokens({ inputTokens: 100, outputTokens: 20, cacheReadTokens: 50, cacheWriteTokens: 3 }))
    .toEqual({ inputTokens: 153, outputTokens: 20, totalTokens: 173, cachedTokens: 53 })
  expect(dshTokens({ inputTokens: -1, outputTokens: 2 })).toBeUndefined()
  expect(dshTokens({ inputTokens: 1, outputTokens: Number.MAX_SAFE_INTEGER })).toBeUndefined()
})

test('추론·도구·다음 단계의 출력과 속도를 측정하고 이전 단계는 보고값으로 한 번만 합친다', () => {
  const frames: MeterReading[] = []
  const meter = dshStream('a', (_id, reading) => frames.push(reading))
  const send = (revision: number, kind: string, extra = {}) => meter.update({ sessionId: 'a', kind, revision, ...extra })
  send(1, 'start')
  send(2, 'sample', { at: 100, phase: 'reasoning', output: 4 })
  send(3, 'sample', { at: 600, phase: 'tool', output: 14 })
  send(99, 'sample', { sessionId: 'other', at: 900, phase: 'answer', output: 500 })
  send(3, 'sample', { at: 600, phase: 'answer', output: 120 })
  expect(frames.at(-1)?.turnLive).toMatchObject({ phase: 'tool', estimated: true, outputTokens: 14, rate: 20 })
  send(4, 'end', { seq: 10, first: 100, at: 600, output: 14, usage: { inputTokens: 40, outputTokens: 10, cacheReadTokens: 10, reasoningTokens: 4 } })
  expect(frames.at(-1)).toMatchObject({ turnLive: { outputTokens: 10, estimated: false }, turnUsage: { totalTokens: 60 }, turnUsageInterim: true })
  send(5, 'start')
  send(6, 'sample', { at: 4000, phase: 'answer', output: 5 })
  expect(frames.at(-1)?.turnLive.outputTokens).toBe(15)
  expect(frames.at(-1)?.turnLive.rate).toBeUndefined()
  send(7, 'end', { seq: 14, first: 4000, at: 4500, output: 20, usage: { inputTokens: 50, outputTokens: 15, reasoningTokens: 1 } })
  send(8, 'end', { seq: 14, usage: { inputTokens: 50, outputTokens: 15 } })
  meter.finish()
  send(9, 'start')
  expect(frames.at(-1)).toEqual({
    seq: 14,
    turnLive: { phase: 'done', outputTokens: 25, average: 25, estimated: false },
    turnUsage: { inputTokens: 100, outputTokens: 25, totalTokens: 125, cachedTokens: 10, thoughtTokens: 5 },
    turnUsageInterim: false,
  })
})

test('이전 단계가 뒤늦게 종료돼도 새 단계는 진행하고 잘못된 추정치는 버린다', () => {
  const readings: MeterReading[] = []
  const meter = dshStream('id', (_id, msg) => readings.push(msg))
  const send = (revision:number, kind:string, data = {}) => meter.update({ sessionId:'id', revision, kind, ...data })
  send(1,'start')
  send(2,'end',{ seq:3, usage:{ inputTokens:8, outputTokens:2 } })
  send(3,'start')
  send(4,'end',{ seq:3, usage:{ inputTokens:8, outputTokens:2 } })
  send(5,'sample',{ phase:'answer', at:1200, output:3 })
  send(6,'sample',{ phase:'answer', at:800, output:99 })
  send(7,'sample',{ phase:'answer', at:1500, output:Number.MAX_SAFE_INTEGER })
  expect(readings.at(-1)?.turnLive.outputTokens).toBe(5)
  send(8,'end',{ seq:4, usage:{ inputTokens:10, outputTokens:4 } })
  meter.finish()
  expect(readings.at(-1)).toMatchObject({ seq:4, turnUsage:{ inputTokens:18, outputTokens:6, totalTokens:24 }, turnUsageInterim:false })
})

test('단계 합산이 안전한 정수 범위를 넘으면 직전 확정값을 추정치로 남긴다', () => {
  const emit = vi.fn()
  const meter = dshStream('x', emit)
  for (let i=0; i<2; i++) {
    meter.update({ sessionId:'x', revision:2*i, kind:'start' })
    meter.update({ sessionId:'x', revision:2*i+1, kind:'end', seq:i, usage:{ inputTokens:1, outputTokens:i ? Number.MAX_SAFE_INTEGER-1 : 2 } })
  }
  meter.finish()
  expect(emit.mock.lastCall![1]).toMatchObject({ turnLive:{ estimated:true, outputTokens:2 },
    turnUsage:{ inputTokens:1, outputTokens:2, totalTokens:3 }, turnUsageInterim:true })
})

test('속도가 오래되면 숨기고 취소한 시도의 추정치는 다음 시도에 더하지 않는다', () => {
  vi.useFakeTimers()
  try {
    const emit = vi.fn()
    const meter = dshStream('id', emit)
    const send = (revision: number, kind: string, data = {}) => meter.update({ revision, sessionId: 'id', kind, ...data })
    send(1, 'start')
    send(2, 'sample', { phase: 'answer', output: 5, at: 1000 })
    send(3, 'sample', { phase: 'answer', output: 15, at: 1500 })
    expect(emit.mock.lastCall![1].turnLive.rate).toBe(20)
    vi.advanceTimersByTime(1600)
    expect(emit.mock.lastCall![1].turnLive.rate).toBeUndefined()
    send(4, 'end', { output: 15 })
    send(5, 'start')
    send(6, 'sample', { phase: 'answer', output: 2, at: 10000 })
    meter.finish()
    expect(emit.mock.lastCall![1].turnLive).toMatchObject({ outputTokens: 2, estimated: true, phase: 'done' })
    expect(emit.mock.lastCall![1].turnUsage).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

test('빈 최종 사용량은 출력 추정치를 지우지 않고 확정 단계와 구분한다', () => {
  const emit = vi.fn()
  const meter = dshStream('id',emit)
  const send = (revision:number,kind:string, data = {}) => meter.update({sessionId:'id',revision,kind,...data})
  send(1,'start')
  send(2,'end',{seq:1,usage:{inputTokens:10, outputTokens:4}})
  send(3,'start')
  send(4,'sample',{phase:'answer',at:500,output:5})
  send(5,'end',{seq:2,output:7,usage:{inputTokens:0,outputTokens:0,totalTokens:0}})
  meter.finish()
  expect(emit.mock.lastCall![1]).toMatchObject({ seq:2, turnLive:{phase:'done',estimated:true,outputTokens:11},
    turnUsage:{ inputTokens:10,outputTokens:4 }, turnUsageInterim:true })
})

test('손상된 종료의 단계 번호로 유효한 다음 보고를 막지 않는다', () => {
  const emit = vi.fn()
  const meter = dshStream('id',emit)
  const send = (revision:number,kind:string, data = {}) => meter.update({sessionId:'id',revision,kind,...data})
  send(1,'start')
  send(2,'sample',{phase:'answer',at:500,output:5})
  send(30,'end',{seq:'broken',output:70})
  send(3,'end',{seq:1,usage:{inputTokens:5,outputTokens:7}})
  meter.finish()
  expect(emit.mock.lastCall![1]).toMatchObject({seq:1,turnLive:{phase:'done',estimated:false,outputTokens:7},
    turnUsage:{inputTokens:5,outputTokens:7},turnUsageInterim:false})
})
