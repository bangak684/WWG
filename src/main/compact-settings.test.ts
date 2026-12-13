import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { DEFAULT_COMPACT } from '../shared/compaction'
import { loadCompact, saveCompact } from './compact-settings'

const file = () => join(mkdtempSync(join(tmpdir(), 'wwg-compact-')), 'sub', 'compact.json')

test('파일이 없거나 틀리면 기본값이다', () => {
  expect(loadCompact(file())).toEqual(DEFAULT_COMPACT)
  const f = join(mkdtempSync(join(tmpdir(), 'wwg-compact-')), 'compact.json')
  writeFileSync(f, '{"maxTokens": 10, "idleMinutes": 60}')
  expect(loadCompact(f)).toEqual(DEFAULT_COMPACT)
})

test('저장한 설정을 다시 읽는다', () => {
  const f = file()
  saveCompact(f, { maxTokens: 150_000, idleMinutes: null })
  expect(loadCompact(f)).toEqual({ maxTokens: 150_000, idleMinutes: null })
})
