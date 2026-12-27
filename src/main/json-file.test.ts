import { linkSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { DEFAULT_COMPACT, isCompactSettings } from '../shared/compaction'
import { DEFAULT_LOOK, isLook } from '../shared/themes'
import { loadJson, saveJson } from './json-file'

const dirs: string[] = []
const dir = () => {
  const folder = mkdtempSync(join(tmpdir(), 'wwg-json-'))
  dirs.push(folder)
  return folder
}
afterEach(() => { for (const folder of dirs.splice(0)) rmSync(folder,{recursive:true,force:true}) })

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

test.each([linkSync, symlinkSync])('임시 경로에 연결된 개인 파일에는 설정이나 대화를 쓰지 않는다 · %s', link => {
  const root = dir()
  const target = join(root,'private')
  const file = join(root,'agents.json')
  writeFileSync(target,'private')
  writeFileSync(file,'original')
  link(target, file + '.tmp')
  expect(() => saveJson(file, { key:'new' })).toThrow()
  expect(readFileSync(target,'utf8')).toBe('private')
  expect(readFileSync(file,'utf8')).toBe('original')
})

test('남겨진 일반 임시 파일을 덮지 않고 저장하며 새 파일은 소유자만 읽는다', () => {
  const file = join(dir(),'sessions.json')
  writeFileSync(file + '.tmp', '이전 복구용 데이터')
  saveJson(file,{ sessions:[] })
  expect(readFileSync(file + '.tmp','utf8')).toBe('이전 복구용 데이터')
  expect(JSON.parse(readFileSync(file,'utf8'))).toEqual({ sessions:[] })
  expect(statSync(file).mode & 0o077).toBe(0)
  saveJson(file,{ sessions:[{ title:'내 일' }] })
  expect(statSync(file).mode & 0o077).toBe(0)
})
