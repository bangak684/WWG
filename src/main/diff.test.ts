import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { readDiff } from './diff'

const tmp = () => mkdtempSync(join(tmpdir(), 'wwg-diff-'))
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args])
const texts = (d: Awaited<ReturnType<typeof readDiff>>) => d.lines.map((l) => `${l.kind}:${l.text}`)

function repo(files: Record<string, string>): string {
  const dir = tmp()
  git(dir, 'init', '-b', 'main')
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true })
    writeFileSync(join(dir, name), body)
  }
  git(dir, 'add', '.')
  git(dir, 'commit', '-m', 'init')
  return dir
}

test('수정한 파일의 diff', async () => {
  const dir = repo({ 'a.txt': '1\n2\n3\n' })
  writeFileSync(join(dir, 'a.txt'), '1\n둘\n3\n')
  const d = await readDiff(dir, 'a.txt')
  expect(d.status).toBe('text')
  expect(texts(d)).toEqual(['hunk:@@ -1,3 +1,3 @@', 'ctx:1', 'del:2', 'add:둘', 'ctx:3'])
})

test('추적되지 않은 새 파일은 모든 줄이 추가다', async () => {
  const dir = repo({ 'a.txt': '1\n' })
  writeFileSync(join(dir, '새 파일.txt'), '가\n나\n')
  const d = await readDiff(dir, '새 파일.txt')
  expect(d.status).toBe('text')
  expect(texts(d)).toEqual(['hunk:@@ -0,0 +1,2 @@', 'add:가', 'add:나'])
  expect(d.lines[2].newNo).toBe(2)
})

test('지운 파일과 커밋이 없는 저장소의 새 파일', async () => {
  const dir = repo({ 'a.txt': '1\n' })
  git(dir, 'rm', '-q', 'a.txt')
  expect(texts(await readDiff(dir, 'a.txt'))).toEqual(['hunk:@@ -1 +0,0 @@', 'del:1'])

  const empty = tmp()
  git(empty, 'init', '-b', 'main')
  writeFileSync(join(empty, 'b.txt'), 'x\n')
  expect(texts(await readDiff(empty, 'b.txt'))).toEqual(['hunk:@@ -0,0 +1 @@', 'add:x'])
})

test('변경 목록에 없는 경로는 읽지 않는다', async () => {
  const dir = repo({ 'a.txt': '1\n', 'secret.txt': '비밀\n' })
  writeFileSync(join(dir, 'a.txt'), '2\n')
  for (const path of ['secret.txt', '../a.txt', '/etc/passwd', '*.txt', '--output=x', 'a.txt/../secret.txt']) {
    expect(await readDiff(dir, path)).toEqual({ path, status: 'gone', lines: [], truncated: false })
  }
  expect(await readDiff(tmp(), 'a.txt')).toEqual({ path: 'a.txt', status: 'gone', lines: [], truncated: false })
})

test('경로의 별표를 패턴으로 읽지 않는다', async () => {
  const dir = repo({ '*.txt': '별\n', 'b.txt': 'b\n' })
  writeFileSync(join(dir, '*.txt'), '별표\n')
  writeFileSync(join(dir, 'b.txt'), 'bb\n')
  expect(texts(await readDiff(dir, '*.txt'))).toEqual(['hunk:@@ -1 +1 @@', 'del:별', 'add:별표'])
})

test('하위 폴더에서 연 세션도 저장소 맨 위 기준 경로로 읽는다', async () => {
  const dir = repo({ 'sub/x.txt': 'a\n', 'top.txt': 't\n' })
  writeFileSync(join(dir, 'top.txt'), 'tt\n')
  writeFileSync(join(dir, 'sub/new.txt'), 'n\n')
  expect(texts(await readDiff(join(dir, 'sub'), 'top.txt'))).toEqual(['hunk:@@ -1 +1 @@', 'del:t', 'add:tt'])
  expect(texts(await readDiff(join(dir, 'sub'), 'sub/new.txt'))).toEqual(['hunk:@@ -0,0 +1 @@', 'add:n'])
})

test('바이너리, 새 폴더, 바깥을 가리키는 링크', async () => {
  const dir = repo({ 'a.txt': '1\n' })
  writeFileSync(join(dir, 'img.bin'), Buffer.from([0, 1, 2, 0, 255]))
  expect((await readDiff(dir, 'img.bin')).status).toBe('binary')

  mkdirSync(join(dir, '새 폴더'))
  writeFileSync(join(dir, '새 폴더', 'c.txt'), 'c\n')
  expect((await readDiff(dir, '새 폴더/')).status).toBe('folder')

  // 링크가 가리키는 파일의 내용이 아니라 링크 자체(경로)를 보여 준다
  const outside = join(tmp(), 'outside.txt')
  writeFileSync(outside, '바깥 내용\n')
  symlinkSync(outside, join(dir, 'link'))
  const d = await readDiff(dir, 'link')
  expect(texts(d).join('\n')).not.toContain('바깥 내용')
  expect(texts(d)).toContain(`add:${outside}`)
})
