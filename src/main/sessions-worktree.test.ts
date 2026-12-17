import { expect, test, vi } from 'vitest'
import type { GitInfo, WwgEvent } from '../shared/types'
import { SessionManager, type Sdk } from './sessions'
import type { WorktreeRecord } from './worktrees'

const WS = '/repo'
const REC: WorktreeRecord = { workspace: WS, path: '/data/worktrees/repo-1/1213-1604-ab12', cwd: '/data/worktrees/repo-1/1213-1604-ab12', branch: 'wwg/1213-1604-ab12', createdAt: 1 }
const NO_GIT: GitInfo = { isRepo: false, branch: null, changes: [] }

// 끝나지 않는 실행. close를 부르면 끝난다
function fakeRun(params: { options: Record<string, unknown> }) {
  let stop: () => void = () => {}
  const done = new Promise<void>((resolve) => (stop = resolve))
  return {
    params,
    close: vi.fn(() => stop()),
    interrupt: vi.fn(async () => {}),
    supportedModels: vi.fn(async () => []),
    setModel: vi.fn(async () => {}),
    setPermissionMode: vi.fn(async () => {}),
    getContextUsage: vi.fn(async () => ({ percentage: 0 })),
    async *[Symbol.asyncIterator]() {
      await done
    },
  }
}

function setup(records: WorktreeRecord[] = []) {
  const runs: ReturnType<typeof fakeRun>[] = []
  const sdk = {
    query: vi.fn((params: { options: Record<string, unknown> }) => { const r = fakeRun(params); runs.push(r); return r }),
    listSessions: vi.fn(async ({ dir }: { dir: string }) => (dir === WS ? [{ sessionId: 'main-1', summary: '본 폴더', lastModified: 10 }] : dir === REC.cwd ? [{ sessionId: 'wt-1', summary: '워크트리에서', lastModified: 20 }] : [])),
    getSessionMessages: vi.fn(async () => []),
  }
  const events: WwgEvent[] = []
  const create = vi.fn(async () => REC)
  const readGit = vi.fn(async () => NO_GIT)
  const manager = new SessionManager({ sdk: sdk as unknown as Sdk, env: {}, emit: (e) => events.push(e), readGit, worktrees: { list: (w) => records.filter((r) => r.workspace === w), create } })
  return { manager, sdk, runs, events, create, readGit }
}

test('워크트리 새 세션은 워크트리 안에서 돌고, 원래 작업공간 아래에 묶인다', async () => {
  const { manager, runs, create, readGit } = setup()
  const view = await manager.open(WS, null, undefined, { worktree: true })
  expect(create).toHaveBeenCalledWith(WS)
  expect(view).toMatchObject({ dir: REC.cwd, workspace: WS, worktree: { path: REC.path, branch: REC.branch } })
  expect(readGit).toHaveBeenCalledWith(REC.cwd)
  await manager.send(view.key, '안녕')
  expect(runs[0].params.options.cwd).toBe(REC.cwd)
  expect(manager.worktreeOf(view.key)).toEqual({ path: REC.path, branch: REC.branch })
})

test('같은 폴더에서 새 세션을 열 때 원래 세션의 워크트리만 이어 쓴다', async () => {
  const { manager, create } = setup()
  const source = await manager.open(WS, null, undefined, { worktree: true })
  const next = await manager.open(WS, null, undefined, { worktreeOf: source.key })
  expect(next).toMatchObject({ dir: REC.cwd, workspace: WS, worktree: source.worktree })
  expect(next.key).not.toBe(source.key)
  expect(create).toHaveBeenCalledTimes(1)
  await expect(manager.open('/other', null, undefined, { worktreeOf: source.key })).rejects.toThrow('잘못된 요청')
  await expect(manager.open(WS, null, undefined, { worktreeOf: 'unknown' })).rejects.toThrow('잘못된 요청')
})

test('보통 새 세션은 워크트리를 만들지 않는다', async () => {
  const { manager, create } = setup()
  const view = await manager.open(WS, null)
  expect(create).not.toHaveBeenCalled()
  expect(view.dir).toBe(WS)
  expect(view.worktree).toBeUndefined()
  expect(manager.worktreeOf(view.key)).toBeNull()
})

test('목록에 WWG 워크트리의 세션이 섞이고, 열면 워크트리 안에서 이어 한다', async () => {
  const { manager, sdk, runs } = setup([REC])
  const list = await manager.list(WS)
  expect(list.map((m) => [m.sessionId, m.dir, m.worktree?.branch])).toEqual([
    ['wt-1', REC.cwd, REC.branch],
    ['main-1', WS, undefined],
  ])
  const view = await manager.open(WS, 'wt-1')
  expect(sdk.getSessionMessages).toHaveBeenCalledWith('wt-1', { dir: REC.cwd })
  expect(view).toMatchObject({ dir: REC.cwd, workspace: WS, worktree: { branch: REC.branch } })
  await manager.send(view.key, '이어서')
  expect(runs[0].params.options).toMatchObject({ cwd: REC.cwd, resume: 'wt-1' })
})

test('워크트리를 지우기 전에 그 안의 세션만 닫고 화면에서 뺀다', async () => {
  const { manager, runs, events } = setup()
  const wt = await manager.open(WS, null, undefined, { worktree: true })
  const plain = await manager.open(WS, null)
  await manager.send(wt.key, '일해')
  await manager.send(plain.key, '일해')
  expect(manager.busyIn(REC.path)).toBe(true)
  expect(manager.isActive(plain.key)).toBe(true)
  await manager.dropWorktree(REC.path)
  expect(runs[0].close).toHaveBeenCalled()
  expect(runs[1].close).not.toHaveBeenCalled()
  expect(events).toContainEqual({ type: 'gone', key: wt.key })
  expect(manager.busyIn(REC.path)).toBe(false)
  expect(() => manager.worktreeOf(wt.key)).toThrow()
})

test('워크트리 세션의 프로바이더는 원래 작업공간의 기본값을 따른다', async () => {
  const providers = { forSession: vi.fn(() => 'bedrock'), remember: vi.fn(), has: vi.fn(() => true), kind: vi.fn(() => 'bedrock'), env: vi.fn((_id: string, base: Record<string, string>) => base), redact: vi.fn((t: string) => t) }
  const manager = new SessionManager({
    sdk: { query: vi.fn(), listSessions: vi.fn(async () => []), getSessionMessages: vi.fn(async () => []) } as unknown as Sdk,
    env: {}, emit: () => {}, readGit: async () => NO_GIT, providers: providers as never,
    worktrees: { list: () => [], create: async () => REC },
  })
  const view = await manager.open(WS, null, undefined, { worktree: true })
  expect(providers.forSession).toHaveBeenCalledWith(null, WS)
  expect(view.provider).toBe('bedrock')
})
