import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { createArchive } from './archive'

const folders: string[] = []
afterEach(() => { for (const root of folders.splice(0)) rmSync(root, { recursive:true, force:true }) })
function folder() {
  const dir = mkdtempSync(join(tmpdir(), 'wwg-archive-'))
  folders.push(dir)
  return dir
}
const file = () => join(folder(), 'sub', 'archive.json')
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
  const f = join(folder(), 'archive.json')
  writeFileSync(f, '{"sessions": [{"sessionId": 1}, "x"]}')
  expect(createArchive(f).all()).toEqual([])
})

test('보관·복원 저장에 실패하면 메모리에만 변경하지 않고 수리 뒤 다시 저장한다', () => {
  const f = file()
  const archive = createArchive(f)
  archive.add(rec('one'))
  mkdirSync(f + '.tmp')
  try {
    expect(() => archive.add(rec('two'))).toThrow()
    expect(archive.all()).toEqual([rec('one')])
    expect(() => archive.take('one')).toThrow()
    expect(archive.has('one')).toBe(true)
  } finally { rmSync(f + '.tmp', { recursive:true }) }
  archive.add(rec('two',2))
  expect(createArchive(f).all()).toEqual([rec('two',2),rec('one')])
})

test('손상된 보관 목록을 추가 기록으로 덮지 않고 다른 창에서 복원한 항목을 다시 숨기지 않는다', () => {
  const f = file()
  mkdirSync(dirname(f), { recursive:true })
  const bad = '{"sessions":[null]}'
  writeFileSync(f,bad)
  const first = createArchive(f)
  expect(() => first.add(rec('new'))).toThrow()
  expect(readFileSync(f,'utf8')).toBe(bad)
  writeFileSync(f, JSON.stringify({ sessions:[rec('first')] }))
  const other = createArchive(f)
  expect(first.has('first')).toBe(true)
  other.take('first')
  first.add(rec('new'))
  expect(other.all()).toEqual([rec('new')])
})

test('보관 시각이 손상되거나 한 대화에 두 날짜가 있으면 삭제 대상으로 내놓거나 덮어쓰지 않는다', () => {
  const f = join(folder(),'archive.json')
  const store = createArchive(f)
  for (const sessions of [[rec('s1',-1)], [rec('s1'),rec('s1',100)], [rec('  ')], [{...rec('s1'),dir:''}]]) {
    const content = JSON.stringify({sessions})
    writeFileSync(f,content)
    expect(store.all()).toEqual([])
    expect(() => store.add(rec('new'))).toThrow()
    expect(readFileSync(f,'utf8')).toEqual(content)
  }
  writeFileSync(f,JSON.stringify({sessions:[rec('s1')]}))
  expect(store.all()).toEqual([rec('s1')])
  expect(() => store.add(rec('s2', NaN))).toThrow()
  expect(createArchive(f).all()).toEqual([rec('s1')])
})
