import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { createUsageStore } from './usage'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive:true, force:true }) })
const file = () => {
  const root = mkdtempSync(join(tmpdir(), 'wwg-usage-'))
  roots.push(root)
  return join(root, 'usage.json')
}
const at = (month: number, day: number, hour = 12) => new Date(2026, month - 1, day, hour).getTime()
const u = (costUsd: number | null, inputTokens = 0, outputTokens = 0) => ({ costUsd, inputTokens, outputTokens })

test('기본 객체 속성과 같은 세션·제공자 이름을 별개로 읽고 저장한다', () => {
  const f = file(), store = createUsageStore(f), now = at(12,3)
  expect(store.of('constructor')).toBeNull()
  const total = u(null, 8, 3)
  store.record({ sessionId:'constructor', provider:'toString', workspace:'/project', now, total, fresh:true })
  const saved = createUsageStore(f)
  expect(saved.of('constructor')).toEqual(total)
  expect(saved.report(now,true).days?.[0].byProvider.toString).toEqual(total)
})

test('원본 계측 저장 실패 후 같은 단계로 재시도하면 디스크에도 정확히 한 건 남긴다', () => {
  const f = file(), store = createUsageStore(f), now = at(12,3)
  const step = { seq:1, time:now, usage:u(null,8,2), provider:'deepseek' }
  mkdirSync(f + '.tmp')
  expect(() => store.importSteps('id','/project',[step])).toThrow()
  rmSync(f + '.tmp', { recursive:true })
  store.importSteps('id','/project',[step])
  const saved = createUsageStore(f)
  expect(saved.of('id', true)).toEqual(step.usage)
  expect(saved.report(now).folders[0].today).toEqual(step.usage)
})

test('손상된 금액·토큰과 단계는 정상 사용량을 덮어쓰지 않는다', () => {
  const f = file(), now = at(12,3)
  writeFileSync(f,JSON.stringify({ sessions:{ negative:u(-1), invalid:u(null,.5), big:u(0,Number.MAX_SAFE_INTEGER,2), ok:u(.2,5,1) } }))
  const store = createUsageStore(f)
  for (const id of ['invalid','negative','big']) expect(store.of(id)).toBeNull()
  store.record({ sessionId:'ok', now, provider:'cli', workspace:'/project', total:u(null,NaN,5), fresh:false })
  expect(store.of('ok')).toEqual(u(.2,5,1))
  const step = { seq:1, time:now, usage:u(null,8,2), provider:'deepseek' }
  store.importSteps('id','/project',[{ ...step,seq:2,usage:u(null,-1,5) },step])
  expect(store.of('id')).toEqual(step.usage)
})

test('금액 없는 사용량도 저장하고 폴더 합계에는 알려진 금액만 더한다', () => {
  const f = file()
  const store = createUsageStore(f)
  const record = { sessionId: 's', workspace: '/w', provider: 'codex', fresh: true, now: at(12, 3) }
  store.record({ ...record, total: u(null, 100, 5) })
  store.record({ ...record, total: u(null, 120, 6) })
  store.record({ ...record, total: u(null, 120, 6) })
  const saved = createUsageStore(f)
  expect(saved.of('s')).toEqual(u(null, 120, 6))
  expect(saved.report(record.now).folders[0].today).toEqual(u(null, 120, 6))
  saved.record({ ...record, sessionId: 's2', provider: 'login', total: u(1, 10, 1) })
  const report = saved.report(record.now)
  expect(report.folders[0].today).toEqual(u(1, 130, 7))
  expect(report.providers.find((r) => r.id === 'codex')?.month).toEqual(u(null, 120, 6))
})

test('세션의 누적값에서 늘어난 만큼만 그날의 폴더·프로바이더에 더한다', () => {
  const store = createUsageStore(file())
  store.record({ sessionId: 's1', workspace: '/w/shop', provider: 'login', total: u(1, 100, 10), fresh: true, now: at(12, 3) })
  store.record({ sessionId: 's1', workspace: '/w/shop', provider: 'login', total: u(1.5, 160, 25), fresh: false, now: at(12, 3) })
  store.record({ sessionId: 's2', workspace: '/w/blog', provider: 'bedrock', total: u(2, 50, 5), fresh: true, now: at(12, 3) })
  expect(store.of('s1')).toEqual(u(1.5, 160, 25))
  expect(store.report(at(12, 3))).toEqual({
    folders: [{ id: '/w/blog', today: u(2, 50, 5), month: u(2, 50, 5) }, { id: '/w/shop', today: u(1.5, 160, 25), month: u(1.5, 160, 25) }],
    providers: [{ id: 'bedrock', today: u(2, 50, 5), month: u(2, 50, 5) }, { id: 'login', today: u(1.5, 160, 25), month: u(1.5, 160, 25) }],
  })
})

test('오늘과 이번 달을 나눠 모으고 지난달은 뺀다', () => {
  const store = createUsageStore(file())
  store.record({ sessionId: 'a', workspace: '/w', provider: 'login', total: u(4), fresh: true, now: at(11, 30) })
  store.record({ sessionId: 'b', workspace: '/w', provider: 'login', total: u(2), fresh: true, now: at(12, 1) })
  store.record({ sessionId: 'c', workspace: '/w', provider: 'login', total: u(1), fresh: true, now: at(12, 3) })
  expect(store.report(at(12, 3)).folders).toEqual([{ id: '/w', today: u(1), month: u(3) }])
})

test('WWG 밖에서 쓰던 세션을 이어 하면 첫 결과는 기준으로만 삼는다', () => {
  const store = createUsageStore(file())
  store.record({ sessionId: 'old', workspace: '/w', provider: 'login', total: u(9, 900, 90), fresh: false, now: at(12, 3) })
  expect(store.report(at(12, 3)).folders).toEqual([])
  store.record({ sessionId: 'old', workspace: '/w', provider: 'login', total: u(9.5, 950, 95), fresh: false, now: at(12, 3) })
  expect(store.report(at(12, 3)).folders).toEqual([{ id: '/w', today: u(0.5, 50, 5), month: u(0.5, 50, 5) }])
})

test('파일에 남고, 깨진 파일은 빈 상태로 읽는다', () => {
  const f = file()
  createUsageStore(f).record({ sessionId: 's1', workspace: '/w', provider: 'login', total: u(1, 10, 1), fresh: true, now: at(12, 3) })
  expect(createUsageStore(f).of('s1')).toEqual(u(1, 10, 1))
  expect(createUsageStore(f).report(at(12, 3)).folders).toHaveLength(1)
  expect(JSON.parse(readFileSync(f, 'utf8'))).toHaveProperty('days')
  writeFileSync(f, '{깨짐')
  expect(createUsageStore(f).report(at(12, 3))).toEqual({ folders: [], providers: [] })
})

test.each(['{깨짐', 'null', '[]', '{"days":[]}', '{"sessions":{"wrong":{}},"cursors":false}'])('손상된 사용량 파일은 유지하고 복구 뒤 같은 원본 단계를 한 번만 반영한다 · %s', damaged => {
  const f = file(), now = at(12,3)
  const store = createUsageStore(f)
  const record = { sessionId:'s', workspace:'/w', provider:'login', fresh:true, now, total:u(1,5,3) }
  const step = { seq:5, time:now, usage:u(null,8,2), provider:'deepseek' }
  store.record(record)
  const saved = readFileSync(f,'utf8')
  writeFileSync(f, damaged)
  expect(() => store.importSteps('d','/w',[step])).toThrow()
  expect(() => createUsageStore(f).record(record)).toThrow()
  expect(store.of('s')).toEqual(record.total)
  expect(readFileSync(f,'utf8')).toBe(damaged)
  writeFileSync(f, saved)
  store.importSteps('d','/w',[step,step])
  expect(createUsageStore(f).report(now).folders[0].today).toEqual(u(1,13,5))
})

test.each(['{"days":', '{"sessions":[]}'])('조회할 세션이 많아도 손상된 파일은 변경되기 전까지 한 번만 해석한다 · %s', damaged => {
  const f = file(), now = at(12,3)
  const store = createUsageStore(f)
  const record = { sessionId:'s', workspace:'/w', provider:'login', fresh:true, now, total:u(1,5,3) }
  store.record(record)
  writeFileSync(f, damaged)
  const parser = vi.spyOn(JSON, 'parse')
  try {
    for (let i = 0; i < 20; i++) store.of(String(i))
    expect(store.canResumeSteps('s', 1)).toBe(false)
    expect(store.of('s')).toEqual(record.total)
    expect(() => store.record(record)).toThrow()
    expect(parser.mock.calls.filter(([text]) => text === damaged)).toHaveLength(1)
  } finally { parser.mockRestore() }
  expect(readFileSync(f, 'utf8')).toBe(damaged)
  writeFileSync(f, '{}')
  expect(store.of('s')).toBeNull()
  store.record(record)
  expect(createUsageStore(f).of('s')).toEqual(record.total)
})

test('사용량을 저장하는 두 창이 서로의 새 합계와 원본 커서를 덮어쓰지 않는다', () => {
  const f = file(), now = at(12,3)
  const a = createUsageStore(f), b = createUsageStore(f)
  const step = { seq:1, time:now, usage:u(null,8,2), provider:'deepseek' }
  expect(a.of('d')).toBeNull()
  b.importSteps('d','/w',[step])
  a.record({ sessionId:'s', workspace:'/w', provider:'login', fresh:true, now, total:u(1,5,3) })
  b.importSteps('d','/w',[step,{ ...step,seq:2 }])
  expect(createUsageStore(f).report(now).folders[0].today).toEqual(u(1,21,7))
  expect(a.of('d',true)).toEqual(u(null,16,4))
})

test('원본 커서가 생긴 DeepSeek 세션은 임시 ACP 누적값과 같은 차례를 두 번 세지 않는다', () => {
  const f = file(), now = at(12,3)
  const store = createUsageStore(f)
  const step = { seq:1, time:now, usage:u(null,8,2), provider:'deepseek/go' }
  store.importSteps('d','/w',[step])
  store.record({ sessionId:'d', workspace:'/w', provider:'deepseek', fresh:'tokens', now, total:u(null,16,4) })
  store.importSteps('d','/w',[{ ...step,seq:2 }])
  const saved = createUsageStore(f)
  expect(saved.of('d',true)).toEqual(u(null,16,4))
  expect(saved.report(now).providers.map(p => p.id)).toEqual(['deepseek/go'])
})
