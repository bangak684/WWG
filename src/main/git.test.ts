import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { parseNumstat, parseUntracked, readGit } from './git'

const tmp = () => mkdtempSync(join(tmpdir(), 'wwg-git-'))
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args])

test('numstat 줄을 해석한다', () => {
  expect(parseNumstat('84\t3\tsrc/App.tsx\n-\t-\timg.png\n\n')).toEqual([
    { path: 'src/App.tsx', added: 84, deleted: 3 },
    { path: 'img.png', added: null, deleted: null },
  ])
})

test('추적되지 않은 파일만 고른다', () => {
  expect(parseUntracked('?? new.txt\n M a.ts\n?? 한글 폴더/b.txt\n')).toEqual(['new.txt', '한글 폴더/b.txt'])
})

test('git 저장소가 아니거나 없는 폴더', async () => {
  expect(await readGit(tmp())).toEqual({ isRepo: false, branch: null, changes: [] })
  expect(await readGit(join(tmp(), '없는-폴더'))).toEqual({ isRepo: false, branch: null, changes: [] })
})

test('커밋이 없는 저장소는 새 파일만 보여 준다', async () => {
  const dir = tmp()
  git(dir, 'init', '-b', 'main')
  writeFileSync(join(dir, 'a.txt'), 'x\n')
  expect(await readGit(dir)).toEqual({ isRepo: true, branch: 'main', changes: [{ path: 'a.txt', added: null, deleted: null }] })
})

test('수정한 파일의 줄 수와 새 파일을 함께 보여 준다', async () => {
  const dir = tmp()
  git(dir, 'init', '-b', 'main')
  writeFileSync(join(dir, 'a.txt'), '1\n2\n')
  git(dir, 'add', '.'); git(dir, 'commit', '-m', 'init')
  writeFileSync(join(dir, 'a.txt'), '1\n2\n3\n')
  writeFileSync(join(dir, 'b.txt'), 'new\n')
  expect(await readGit(dir)).toEqual({ isRepo: true, branch: 'main', changes: [{ path: 'a.txt', added: 1, deleted: 0 }, { path: 'b.txt', added: null, deleted: null }] })
})

test('공백과 한글이 든 파일 이름을 따옴표 없이 보여 준다', async () => {
  const dir = tmp()
  git(dir, 'init', '-b', 'main')
  writeFileSync(join(dir, '회의 메모.txt'), '1\n')
  git(dir, 'add', '.'); git(dir, 'commit', '-m', 'init')
  writeFileSync(join(dir, '회의 메모.txt'), '1\n2\n')
  writeFileSync(join(dir, '새 파일.txt'), 'new\n')
  expect((await readGit(dir)).changes).toEqual([{ path: '회의 메모.txt', added: 1, deleted: 0 }, { path: '새 파일.txt', added: null, deleted: null }])
})
