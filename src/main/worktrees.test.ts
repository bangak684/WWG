import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { createWorktree, createWorktreeStore, DETACHED, git, LOOSE_IN_WORKSPACE, LOOSE_IN_WORKTREE, MERGE_CONFLICT, mergeWorktree, NO_COMMIT, NO_REMOTE, NOT_A_REPO, NOTHING_TO_MERGE, pushWorktree, removeWorktree, worktreeName } from './worktrees'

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

// 합치기·푸시: 워크트리에서 커밋을 하나 만든 저장소
async function worked(file = 'app/b.txt', text = 'new\n') {
  const dir = repo()
  const rec = await createWorktree(dir, { root: tmp(), git, now: NOW, suffix: 'ab12' })
  writeFileSync(join(rec.path, file), text)
  sh(rec.path, 'add', '.')
  sh(rec.path, 'commit', '-m', 'work')
  return { dir, rec }
}

test('워크트리 브랜치를 원래 브랜치에 합친다', async () => {
  const { dir, rec } = await worked()
  const ask = vi.fn(async () => true)
  expect(await mergeWorktree(rec, { git, ask })).toBe("main에 커밋 1개를 합쳤습니다. '정리'로 워크트리를 지울 수 있습니다.")
  expect(existsSync(join(dir, 'app', 'b.txt'))).toBe(true)
  expect(ask).toHaveBeenCalledWith(expect.stringMatching(/^wwg\/1213-1604-ab12의 커밋 1개를 main에 합칠까요\?\n.*1 file changed/), '합치기')
})

test('합치기를 취소하면 아무것도 바꾸지 않는다', async () => {
  const { dir, rec } = await worked()
  expect(await mergeWorktree(rec, { git, ask: async () => false })).toBeNull()
  expect(existsSync(join(dir, 'app', 'b.txt'))).toBe(false)
})

test('합칠 커밋이 없으면 묻지 않고 알린다', async () => {
  const dir = repo()
  const rec = await createWorktree(dir, { root: tmp(), git, now: NOW, suffix: 'ab12' })
  const ask = vi.fn(async () => true)
  await expect(mergeWorktree(rec, { git, ask })).rejects.toThrow(NOTHING_TO_MERGE)
  expect(ask).not.toHaveBeenCalled()
})

test('충돌이 나는 합치기는 묻지 않고 거절하고 원래 폴더를 그대로 둔다', async () => {
  const { dir, rec } = await worked('app/a.txt', 'worktree\n')
  writeFileSync(join(dir, 'app', 'a.txt'), 'main\n')
  sh(dir, 'commit', '-am', 'main change')
  const ask = vi.fn(async () => true)
  await expect(mergeWorktree(rec, { git, ask })).rejects.toThrow(MERGE_CONFLICT)
  expect(ask).not.toHaveBeenCalled()
  expect(sh(dir, 'status', '--porcelain')).toBe('')
  expect(sh(dir, 'log', '--oneline').trim().split('\n')).toHaveLength(2)
})

test('커밋하지 않은 변경이 있으면 확인 글에서 알린다', async () => {
  const { dir, rec } = await worked()
  writeFileSync(join(dir, 'app', 'a.txt'), 'edited\n')
  writeFileSync(join(rec.path, 'loose.txt'), 'x\n')
  const ask = vi.fn(async (_message: string) => false)
  await mergeWorktree(rec, { git, ask })
  expect(ask.mock.calls[0][0]).toContain(LOOSE_IN_WORKTREE)
  expect(ask.mock.calls[0][0]).toContain(LOOSE_IN_WORKSPACE)
})

test('원래 폴더의 변경과 겹쳐 git이 거부하면 원래 폴더를 그대로 둔다', async () => {
  const { dir, rec } = await worked()
  writeFileSync(join(dir, 'app', 'b.txt'), 'mine\n') // 추적되지 않은 같은 이름의 파일
  await expect(mergeWorktree(rec, { git, ask: async () => true })).rejects.toThrow()
  expect(readFileSync(join(dir, 'app', 'b.txt'), 'utf8')).toBe('mine\n')
  expect(sh(dir, 'log', '--oneline').trim().split('\n')).toHaveLength(1)
})

test('브랜치 위에 있지 않은 원래 폴더에는 합치지 않는다', async () => {
  const { dir, rec } = await worked()
  sh(dir, 'checkout', '--detach')
  await expect(mergeWorktree(rec, { git, ask: async () => true })).rejects.toThrow(DETACHED)
})

test('워크트리 브랜치를 원격에 푸시한다', async () => {
  const { dir, rec } = await worked()
  const remote = tmp()
  sh(remote, 'init', '--bare')
  sh(dir, 'remote', 'add', 'origin', remote)
  const ask = vi.fn(async () => true)
  expect(await pushWorktree(rec, { git, ask })).toBe('origin에 wwg/1213-1604-ab12를 푸시했습니다.')
  expect(ask).toHaveBeenCalledWith('브랜치 wwg/1213-1604-ab12를 origin에 푸시할까요?', '푸시')
  expect(sh(remote, 'branch', '--list', 'wwg/*')).toContain('wwg/1213-1604-ab12')
})

test('푸시를 취소하면 보내지 않고, 원격이 없으면 묻지 않고 알린다', async () => {
  const { dir, rec } = await worked()
  const ask = vi.fn(async () => false)
  await expect(pushWorktree(rec, { git, ask })).rejects.toThrow(NO_REMOTE)
  expect(ask).not.toHaveBeenCalled()
  const remote = tmp()
  sh(remote, 'init', '--bare')
  sh(dir, 'remote', 'add', 'up', remote)
  expect(await pushWorktree(rec, { git, ask })).toBeNull()
  expect(sh(remote, 'branch', '--list', 'wwg/*')).toBe('')
})
