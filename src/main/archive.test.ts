import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { createArchive } from './archive'

const file = () => join(mkdtempSync(join(tmpdir(), 'wwg-archive-')), 'sub', 'archive.json')
const rec = (sessionId: string, archivedAt = 1) => ({ sessionId, agent: 'claude', dir: '/a', title: sessionId, archivedAt })

test('보관한 세션을 기억하고, 앱을 다시 켜도 남는다', () => {
  const f = file()
  const a = createArchive(f)
  a.add(rec('s1'))
  a.add(rec('s2', 5))
  a.add(rec('s1', 9)) // 같은 세션을 다시 보관하면 하나만 남는다
  expect(a.all().map((r) => [r.sessionId, r.archivedAt])).toEqual([['s1', 9], ['s2', 5]])
  expect(a.has('s2')).toBe(true)
  expect(createArchive(f).all()).toHaveLength(2)
  expect(a.take('s2')?.archivedAt).toBe(5)
  expect(a.take('s2')).toBeUndefined()
  expect(createArchive(f).all().map((r) => r.sessionId)).toEqual(['s1'])
})

test('파일이 틀리면 빈 보관함으로 시작한다', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'wwg-archive-')), 'archive.json')
  writeFileSync(f, '{"sessions": [{"sessionId": 1}, "x"]}')
  expect(createArchive(f).all()).toEqual([])
})
