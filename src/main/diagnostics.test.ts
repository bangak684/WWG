import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { areaOf, diagnostics } from './diagnostics'
import { causeOf } from '../shared/diagnostics'

test('진단에서 인증·한도·연결·재개·시간 초과를 구별한다', () => {
  expect(['401 Unauthorized', "You've hit your 5-hour limit", 'ECONNRESET', 'session/resume', '응답 시간 초과'].map(causeOf))
    .toEqual(['auth', 'quota', 'network', 'resume', 'timeout'])
  expect(areaOf('wwg:setEffort')).toBe('models')
})

test('진단은 최근 100건의 분류와 시각만 저장하고 재시작·삭제를 지원한다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wwg-diag-'))
  try {
    const file = join(dir, 'errors.json')
    const log = diagnostics(file)
    for (let n = 0; n < 100; n++) log.record('session', new Error('private conversation'))
    log.record('models', '401 secret-key /Users/example')
    const again = diagnostics(file)
    expect(again.list()).toHaveLength(100)
    expect(again.list()[0]).toEqual({ at: expect.any(Number), area: 'models', cause: 'auth' })
    expect(readFileSync(file, 'utf8')).not.toMatch(/secret|Users|private/)
    again.clear()
    expect(diagnostics(file).list()).toEqual([])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
