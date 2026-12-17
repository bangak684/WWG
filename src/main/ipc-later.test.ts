import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { BUSY_WORKTREE, registerLaterIpc } from './ipc-later'
import type { WorktreeRecord } from './worktrees'

const WT = mkdtempSync(join(tmpdir(), 'wwg-ipc-wt-')) // 있는 폴더여야 변경 여부를 묻는다
const REC: WorktreeRecord = { workspace: '/a', path: WT, cwd: WT, branch: 'wwg/1', createdAt: 1 }
const input = { workspace: '/a', agent: 'claude', prompt: '정리해줘', repeat: { kind: 'daily', time: '09:00' }, worktree: false }

function setup(over: { busy?: boolean; dirty?: boolean; confirm?: boolean } = {}) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const manager = { worktreeOf: vi.fn((key: string) => (key === 'k' ? { path: REC.path, branch: REC.branch } : key === 'foreign' ? { path: '/elsewhere', branch: 'x' } : null)), busyIn: vi.fn(() => over.busy ?? false), dropWorktree: vi.fn(async () => {}), rewind: vi.fn(async (_key: string, _id: string, ask: (m: string) => Promise<boolean>) => ((await ask('되돌릴까요?')) ? '되돌렸습니다' : null)), fork: vi.fn(async () => ({ view: { key: 'f1' }, text: '글' })), rename: vi.fn(async () => {}), archive: vi.fn(), restore: vi.fn(), archived: vi.fn(() => [{ sessionId: 's1' }]), remove: vi.fn(async (_id: string, ask: (m: string) => Promise<boolean>) => ask('지울까요?')) }
  const worktrees = { find: vi.fn((p: string) => (p === REC.path ? REC : undefined)), remove: vi.fn() }
  const scheduler = { all: vi.fn(() => []), add: vi.fn(() => []), remove: vi.fn(() => []), setEnabled: vi.fn(() => []), runNow: vi.fn(async () => []) }
  const git = vi.fn(async (_dir: string, args: string[]): Promise<string> => (args[0] === 'status' ? (over.dirty ? '?? x\n' : '') : ''))
  const confirm = vi.fn(async () => over.confirm ?? true)
  let saved = { maxTokens: 100_000 as number | null, idleMinutes: 60 as number | null }
  const compact = { get: () => saved, set: vi.fn((next: typeof saved) => { saved = next }) }
  let multiSaved: unknown = { notify: 'all', groups: true, worktree: false, archiveDays: null }
  const multi = { get: () => multiSaved as never, set: vi.fn((next: unknown) => { multiSaved = next }) }
  let savedSubagents: unknown = { mode: 'request', limit: 3, agents: {} }
  const subagents = { get: () => savedSubagents as never, set: vi.fn((next: unknown) => { savedSubagents = next }) }
  let savedModels = { hidden: {} }
  const models = { get: () => savedModels, set: vi.fn((next: typeof savedModels) => { savedModels = next }) }
  const hasProvider = (id: string) => ['login', 'p-1'].includes(id)
  const cliModels = vi.fn(async () => [])
  const setLook = vi.fn()
  const setBadge = vi.fn()
  const limits = vi.fn(async (_force: boolean) => [{ id: 'claude' }])
  const ask = vi.fn(async (_message: string, _yes: string) => over.confirm ?? true)
  const openPath = vi.fn(async (_dir: string) => '')
  registerLaterIpc({ handle: (c, fn) => handlers.set(c, fn), manager: { ...manager, cliModels } as never, models, hasProvider, worktrees, scheduler: scheduler as never, agents: { all: [{ id: 'codex' }], choices: [{ id: 'claude' }, { id: 'codex' }] } as never, getWorkspaces: () => ['/a'], git, confirm, ask, compact, multi, subagents, setLook, setBadge, limits: limits as never, openPath })
  const call = (channel: string, ...args: unknown[]) => handlers.get(`wwg:${channel}`)!(...args)
  return { call, handlers, manager, models, cliModels, worktrees, scheduler, git, confirm, ask, compact, multi, subagents, setLook, setBadge, limits, openPath }
}

test('채널 목록', () => {
  expect([...setup().handlers.keys()].sort()).toEqual(['addSchedule', 'agentSettings', 'archiveSession', 'archived', 'cliActivity', 'cliInventory', 'cliModels', 'compactSettings', 'deleteSession', 'fork', 'limits', 'manageCli', 'mergeWorktree', 'modelSettings', 'multiSettings', 'openWorkspace', 'pushWorktree', 'removeAgent', 'removeSchedule', 'removeWorktree', 'renameSession', 'restoreSession', 'revealCli', 'rewindFiles', 'runScheduleNow', 'saveAgent', 'schedules', 'setAgentEnabled', 'setBadge', 'setCompactSettings', 'setLook', 'setModelSettings', 'setMultiSettings', 'setScheduleEnabled', 'setSubagentSettings', 'subagentSettings'].map((n) => `wwg:${n}`))
})

test('WWG가 만든 워크트리만, 도는 세션이 없을 때만 지운다', async () => {
  await expect(setup().call('removeWorktree', 'none')).rejects.toThrow('잘못된 요청')
  await expect(setup().call('removeWorktree', 'foreign')).rejects.toThrow('잘못된 요청')
  const busy = setup({ busy: true })
  await expect(busy.call('removeWorktree', 'k')).rejects.toThrow(BUSY_WORKTREE)
  expect(busy.git).not.toHaveBeenCalled()

  const ok = setup()
  expect(await ok.call('removeWorktree', 'k')).toMatch(/지웠습니다/)
  expect(ok.manager.dropWorktree).toHaveBeenCalledWith(REC.path)
  expect(ok.worktrees.remove).toHaveBeenCalledWith(REC.path)
})

test('변경이 남은 워크트리를 취소하면 아무것도 지우지 않는다', async () => {
  const t = setup({ dirty: true, confirm: false })
  expect(await t.call('removeWorktree', 'k')).toBeNull()
  expect(t.manager.dropWorktree).not.toHaveBeenCalled()
  expect(t.worktrees.remove).not.toHaveBeenCalled()
  expect(t.git.mock.calls.map((c) => c[1][0])).toEqual(['status'])
})

test('예약은 등록된 폴더와 에이전트, 맞는 모양만 받는다', async () => {
  const t = setup()
  await t.call('addSchedule', input)
  expect(t.scheduler.add).toHaveBeenCalledWith(input)
  await expect(t.call('addSchedule', { ...input, workspace: '/b' })).rejects.toThrow('잘못된 요청')
  await expect(t.call('addSchedule', { ...input, agent: 'sh' })).rejects.toThrow('잘못된 요청')
  await expect(t.call('setScheduleEnabled', 'id', 'yes')).rejects.toThrow('잘못된 요청')
  await expect(t.call('removeSchedule', 7)).rejects.toThrow('잘못된 요청')
  await t.call('setScheduleEnabled', 'id', false)
  expect(t.scheduler.setEnabled).toHaveBeenCalledWith('id', false)
})

test('합치기와 푸시도 WWG가 만든 워크트리에서, 도는 세션이 없을 때만 한다', async () => {
  for (const channel of ['mergeWorktree', 'pushWorktree']) {
    await expect(setup().call(channel, 'foreign')).rejects.toThrow('잘못된 요청')
    await expect(setup().call(channel, 7)).rejects.toThrow('잘못된 요청')
    const busy = setup({ busy: true })
    await expect(busy.call(channel, 'k')).rejects.toThrow(BUSY_WORKTREE)
    expect(busy.git).not.toHaveBeenCalled()
  }
})

test('푸시는 확인 창에서 고른 대로 한다', async () => {
  const remote = (t: ReturnType<typeof setup>) => t.git.mockImplementation(async (_dir, args) => (args[0] === 'remote' ? 'origin\n' : ''))
  const no = setup({ confirm: false })
  remote(no)
  expect(await no.call('pushWorktree', 'k')).toBeNull()
  expect(no.git).not.toHaveBeenCalledWith(REC.workspace, ['push', '-u', 'origin', REC.branch])

  const yes = setup()
  remote(yes)
  expect(await yes.call('pushWorktree', 'k')).toMatch(/푸시했습니다/)
  expect(yes.ask).toHaveBeenCalledWith(expect.stringContaining('푸시할까요'), '푸시')
  expect(yes.git).toHaveBeenCalledWith(REC.workspace, ['push', '-u', 'origin', REC.branch])
})

test('되돌리기와 갈라내기는 글자 값만 받고, 되돌리기는 확인 창의 답을 따른다', async () => {
  for (const channel of ['rewindFiles', 'fork']) {
    await expect(setup().call(channel, 'k', 7)).rejects.toThrow('잘못된 요청')
    await expect(setup().call(channel, null, 'u1')).rejects.toThrow('잘못된 요청')
  }
  const yes = setup()
  expect(await yes.call('rewindFiles', 'k', 'u1')).toBe('되돌렸습니다')
  expect(yes.ask).toHaveBeenCalledWith('되돌릴까요?', '되돌리기')
  expect(await setup({ confirm: false }).call('rewindFiles', 'k', 'u1')).toBeNull()
  const f = setup()
  expect(await f.call('fork', 'k', 'u1')).toEqual({ view: { key: 'f1' }, text: '글' })
  expect(f.manager.fork).toHaveBeenCalledWith('k', 'u1')
})

test('자동 압축 설정은 모양이 맞을 때만 바꾼다', async () => {
  const t = setup()
  expect(await t.call('compactSettings')).toEqual({ maxTokens: 100_000, idleMinutes: 60 })
  await expect(t.call('setCompactSettings', { maxTokens: 10, idleMinutes: 60 })).rejects.toThrow('잘못된 요청')
  await expect(t.call('setCompactSettings', 'x')).rejects.toThrow('잘못된 요청')
  expect(t.compact.set).not.toHaveBeenCalled()
  expect(await t.call('setCompactSettings', { maxTokens: null, idleMinutes: 5, extra: 1 })).toEqual({ maxTokens: null, idleMinutes: 5 })
  expect(await t.call('compactSettings')).toEqual({ maxTokens: null, idleMinutes: 5 })
})

test('모양 설정은 아는 테마와 밝기일 때만 바꾼다', async () => {
  const t = setup()
  await expect(t.call('setLook', { theme: 'neon', mode: 'dark' })).rejects.toThrow('잘못된 요청')
  await expect(t.call('setLook', { theme: 'claude' })).rejects.toThrow('잘못된 요청')
  expect(t.setLook).not.toHaveBeenCalled()
  expect(await t.call('setLook', { theme: 'claude', mode: 'dark', extra: 1 })).toEqual({ theme: 'claude', mode: 'dark' })
  expect(t.setLook).toHaveBeenCalledWith({ theme: 'claude', mode: 'dark' })
})

test('세션 이름 바꾸기·보관·삭제는 글자 값만 받고, 삭제는 "영구 삭제" 확인 창을 거친다', async () => {
  const t = setup({ confirm: false })
  await expect(t.call('renameSession', 's1', 3)).rejects.toThrow('잘못된 요청')
  await expect(t.call('archiveSession', { id: 's1' })).rejects.toThrow('잘못된 요청')
  await expect(t.call('deleteSession', null)).rejects.toThrow('잘못된 요청')
  await t.call('renameSession', 's1', '새 이름')
  expect(t.manager.rename).toHaveBeenCalledWith('s1', '새 이름')
  await t.call('archiveSession', 's1')
  expect(t.manager.archive).toHaveBeenCalledWith('s1')
  expect(await t.call('deleteSession', 's1')).toBe(false)
  expect(t.ask).toHaveBeenCalledWith('지울까요?', '영구 삭제')
  expect(await t.call('restoreSession', 's1')).toEqual([{ sessionId: 's1' }])
  expect(t.manager.restore).toHaveBeenCalledWith('s1')
  expect(await t.call('archived')).toEqual([{ sessionId: 's1' }])
})

test('Finder에서는 등록한 폴더만 연다', async () => {
  const t = setup()
  await expect(t.call('openWorkspace', '/etc')).rejects.toThrow('잘못된 요청')
  await expect(t.call('openWorkspace', 3)).rejects.toThrow('잘못된 요청')
  expect(t.openPath).not.toHaveBeenCalled()
  await t.call('openWorkspace', '/a')
  expect(t.openPath).toHaveBeenCalledWith('/a')
  t.openPath.mockResolvedValueOnce('폴더가 없습니다')
  await expect(t.call('openWorkspace', '/a')).rejects.toThrow('폴더가 없습니다')
})

test('여러 세션 설정은 모양이 맞을 때만 바꾸고, 모르는 값은 버린다', async () => {
  const t = setup()
  expect(await t.call('multiSettings')).toEqual({ notify: 'all', groups: true, worktree: false, archiveDays: null })
  await expect(t.call('setMultiSettings', { notify: 'loud', groups: true, worktree: false, archiveDays: null })).rejects.toThrow('잘못된 요청')
  await expect(t.call('setMultiSettings', null)).rejects.toThrow('잘못된 요청')
  expect(t.multi.set).not.toHaveBeenCalled()
  const next = { notify: 'requests', groups: false, worktree: true, archiveDays: 14 }
  expect(await t.call('setMultiSettings', { ...next, extra: 1 })).toEqual(next)
  expect(await t.call('multiSettings')).toEqual(next)
})

test('Dock 배지는 0에서 999 사이의 정수만 받는다', async () => {
  const t = setup()
  await t.call('setBadge', 3)
  await t.call('setBadge', 0)
  expect(t.setBadge.mock.calls).toEqual([[3], [0]])
  for (const bad of [-1, 1.5, 1000, '3', null]) await expect(t.call('setBadge', bad)).rejects.toThrow('잘못된 요청')
})

test('구독 한도는 새로 읽을지만 받는다', async () => {
  const t = setup()
  expect(await t.call('limits')).toEqual([{ id: 'claude' }])
  await t.call('limits', true)
  expect(t.limits.mock.calls).toEqual([[false], [true]])
})

test('하위 에이전트 설정은 잘못된 값을 거절하고 등록한 CLI의 설정만 저장한다', async () => {
  const t = setup()
  const settings = { mode: 'active', limit: 2, agents: {} }
  const row = { enabled: true, role: '검토', model: 'a/one' }
  for (const bad of [null, { ...settings, limit: 7 }, { ...settings, agents: { codex: { ...row, enabled: 'yes' } } }]) {
    await expect(t.call('setSubagentSettings', bad)).rejects.toThrow('잘못된 요청')
  }
  expect(t.subagents.set).not.toHaveBeenCalled()
  const next = { ...settings, agents: { codex: row } }
  expect(await t.call('setSubagentSettings', { ...settings, extra: true, agents: {
    codex: { ...row, command: 'sh', args: ['-c'], approval: 'auto' }, claude: row, unknown: row,
  } })).toEqual(next)
  expect(t.subagents.set).toHaveBeenCalledWith(next)
  expect(await t.call('subagentSettings')).toEqual(next)
  t.subagents.set({ ...settings, agents: { codex: row, removed: row } })
  expect(await t.call('subagentSettings')).toEqual(next)
})

test('모델 목록은 등록된 사용 CLI와 다시 읽기 여부만 받는다', async () => {
  const t = setup()
  for (const bad of [null, 1, 'claude', 'claude:unknown', 'unknown', 'constructor', 'codex:login']) {
    await expect(t.call('cliModels', bad, false)).rejects.toThrow('잘못된 요청')
  }
  await expect(t.call('cliModels', 'codex', 'yes')).rejects.toThrow('잘못된 요청')
  expect(t.cliModels).not.toHaveBeenCalled()
  await t.call('cliModels', 'claude:p-1', true)
  await t.call('cliModels', 'codex', false)
  expect(t.cliModels.mock.calls).toEqual([['claude:p-1', true], ['codex', false]])
})

test('모델 설정은 모르는 사용 CLI와 잘못된 목록을 거절하고 끈 모델만 저장한다', async () => {
  const t = setup()
  expect(await t.call('modelSettings')).toEqual({ hidden: {} })
  for (const hidden of [null, { claude: [] }, { 'claude:gone': ['a'] }, { foo: ['b'] }, { codex: [3] }, { codex: Array(1001).fill('a') }]) {
    await expect(t.call('setModelSettings', { hidden })).rejects.toThrow('잘못된 요청')
  }
  expect(t.models.set).not.toHaveBeenCalled()
  const next = { hidden: { 'claude:login': ['opus'], codex: ['a/one'] } }
  expect(await t.call('setModelSettings', { hidden: { ...next.hidden, 'claude:p-1': [] }, extra: 1 })).toEqual(next)
  expect(await t.call('modelSettings')).toEqual(next)
  t.models.set({ hidden: { codex: ['a/one'], 'claude:gone': ['opus'] } })
  expect(await t.call('modelSettings')).toEqual({ hidden: { codex: ['a/one'] } })
})

test('잠자기 방지는 기존 설정과 호환되고 지정한 모드만 저장한다', async () => {
  const t = setup()
  const old = await t.call('multiSettings') as Record<string, unknown>
  for (const sleepMode of ['display', 'off', 'system']) {
    await t.call('setMultiSettings', { ...old, sleepMode })
    expect(await t.call('multiSettings')).toEqual({ ...old, sleepMode })
  }
  await expect(t.call('setMultiSettings', { ...old, sleepMode: 'bad' })).rejects.toThrow('잘못된 요청')
})
