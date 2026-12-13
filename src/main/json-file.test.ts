import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { DEFAULT_COMPACT, isCompactSettings } from '../shared/compaction'
import { DEFAULT_LOOK, isLook } from '../shared/themes'
import { loadJson, saveJson } from './json-file'

const dir = () => mkdtempSync(join(tmpdir(), 'wwg-json-'))

test('파일이 없거나 모양이 틀리면 기본값이다', () => {
  expect(loadJson(join(dir(), 'none.json'), isCompactSettings, DEFAULT_COMPACT)).toEqual(DEFAULT_COMPACT)
  const f = join(dir(), 'compact.json')
  writeFileSync(f, '{"maxTokens": 10, "idleMinutes": 60}')
  expect(loadJson(f, isCompactSettings, DEFAULT_COMPACT)).toEqual(DEFAULT_COMPACT)
  writeFileSync(f, '{깨진 글')
  expect(loadJson(f, isLook, DEFAULT_LOOK)).toEqual(DEFAULT_LOOK)
})

test('저장한 값을 다시 읽는다. 없는 폴더는 만든다', () => {
  const f = join(dir(), 'sub', 'look.json')
  saveJson(f, { theme: 'claude', mode: 'dark' })
  expect(loadJson(f, isLook, DEFAULT_LOOK)).toEqual({ theme: 'claude', mode: 'dark' })
})
