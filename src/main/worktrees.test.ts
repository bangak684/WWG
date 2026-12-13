import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { createWorktree, createWorktreeStore, git, NO_COMMIT, NOT_A_REPO, removeWorktree, worktreeName } from './worktrees'

const tmp = () => mkdtempSync(join(tmpdir(), 'wwg-wt-'))
const sh = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args]).toString()
const NOW = new Date(2026, 11, 13, 16, 4).getTime()

function repo(): string {
  const dir = tmp()
  sh(dir, 'init', '-b', 'main')
  mkdirSync(join(dir, 'app'))
  writeFileSync(join(dir, 'app', 'a.txt'), 'x\n')
  sh(dir, 'add', '.')
  sh(dir, 'commit', '-m', 'init')
  return dir
}

test('이름은 월일-시분-꼬리', () => {
  expect(worktreeName(new Date(NOW), 'ab12')).toBe('1213-1604-ab12')
})

test('작업공간의 HEAD에서 새 브랜치로 워크트리를 앱 데이터 폴더에 만든다', async () => {
  const dir = repo()
  const root = tmp()
  const rec = await createWorktree(dir, { root, git, now: NOW, suffix: 'ab12' })
  expect(rec.branch).toBe('wwg/1213-1604-ab12')
  expect(rec.path.startsWith(root)).toBe(true)
  expect(rec.cwd).toBe(rec.path)
  expect(rec.workspace).toBe(dir)
  expect(existsSync(join(rec.path, 'app', 'a.txt'))).toBe(true)
  expect(sh(rec.path, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('wwg/1213-1604-ab12')
  expect(sh(dir, 'status', '--porcelain')).toBe('') // 원래 폴더는 그대로다
})

test('작업공간이 저장소의 하위 폴더면 워크트리 안의 같은 자리에서 돈다', async () => {
  const dir = repo()
  const rec = await createWorktree(join(dir, 'app'), { root: tmp(), git, now: NOW, suffix: 'cd34' })
  expect(rec.cwd).toBe(join(rec.path, 'app'))
})

test('git 저장소가 아니거나 커밋이 없으면 알아듣게 거절한다', async () => {
  await expect(createWorktree(tmp(), { root: tmp(), git, now: NOW })).rejects.toThrow(NOT_A_REPO)
  const empty = tmp()
  sh(empty, 'init', '-b', 'main')
  await expect(createWorktree(empty, { root: tmp(), git, now: NOW })).rejects.toThrow(NO_COMMIT)
})

test('깨끗한 워크트리는 묻지 않고 지우고, 병합된 브랜치도 지운다', async () => {
  const dir = repo()
  const rec = await createWorktree(dir, { root: tmp(), git, now: NOW, suffix: 'aaaa' })
  const confirm = vi.fn(async () => true)
  const beforeRemove = vi.fn(async () => {})
  expect(await removeWorktree(rec, { git, confirm, beforeRemove })).toBe(`워크트리와 브랜치 ${rec.branch}를 지웠습니다.`)
  expect(confirm).not.toHaveBeenCalled()
  expect(beforeRemove).toHaveBeenCalledOnce()
  expect(existsSync(rec.path)).toBe(false)
  expect(sh(dir, 'branch', '--list', rec.branch)).toBe('')
})

test('변경이 남은 워크트리는 묻고, 취소하면 그대로 둔다', async () => {
  const dir = repo()
  const rec = await createWorktree(dir, { root: tmp(), git, now: NOW, suffix: 'bbbb' })
  writeFileSync(join(rec.path, 'new.txt'), 'y\n')
  const beforeRemove = vi.fn(async () => {})
  expect(await removeWorktree(rec, { git, confirm: async () => false, beforeRemove })).toBeNull()
  expect(beforeRemove).not.toHaveBeenCalled()
  expect(existsSync(join(rec.path, 'new.txt'))).toBe(true)
})

test('승인하면 변경째 지우고, 병합되지 않은 커밋이 있는 브랜치는 남긴다', async () => {
  const dir = repo()
  const rec = await createWorktree(dir, { root: tmp(), git, now: NOW, suffix: 'cccc' })
  writeFileSync(join(rec.path, 'b.txt'), 'z\n')
  sh(rec.path, 'add', '.')
  sh(rec.path, 'commit', '-m', 'work')
  writeFileSync(join(rec.path, 'dirty.txt'), 'w\n')
  const confirm = vi.fn(async () => true)
  expect(await removeWorktree(rec, { git, confirm, beforeRemove: async () => {} })).toBe(`워크트리를 지웠습니다. 브랜치 ${rec.branch}는 병합되지 않은 커밋이 있어 남겼습니다.`)
  expect(confirm).toHaveBeenCalledOnce()
  expect(existsSync(rec.path)).toBe(false)
  expect(sh(dir, 'branch', '--list', rec.branch).trim()).toBe(rec.branch)
})

test('목록 파일은 작업공간별로 읽고, 디스크에서 사라진 워크트리는 뺀다', () => {
  const file = join(tmp(), 'worktrees.json')
  const live = tmp()
  const store = createWorktreeStore(file)
  store.add({ workspace: '/a', path: live, cwd: live, branch: 'wwg/1', createdAt: 1 })
  store.add({ workspace: '/a', path: '/없는/워크트리', cwd: '/없는/워크트리', branch: 'wwg/2', createdAt: 2 })
  store.add({ workspace: '/b', path: tmp(), cwd: '/x', branch: 'wwg/3', createdAt: 3 })
  const again = createWorktreeStore(file)
  expect(again.list('/a').map((r) => r.branch)).toEqual(['wwg/1'])
  expect(again.find('/없는/워크트리')?.branch).toBe('wwg/2')
  again.remove(live)
  expect(createWorktreeStore(file).list('/a')).toEqual([])
})
