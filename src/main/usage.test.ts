import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { createUsageStore } from './usage'

const file = () => join(mkdtempSync(join(tmpdir(), 'wwg-usage-')), 'usage.json')
const at = (month: number, day: number, hour = 12) => new Date(2026, month - 1, day, hour).getTime()
const u = (costUsd: number | null, inputTokens = 0, outputTokens = 0) => ({ costUsd, inputTokens, outputTokens })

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
