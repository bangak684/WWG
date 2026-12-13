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
  const manager = { worktreeOf: vi.fn((key: string) => (key === 'k' ? { path: REC.path, branch: REC.branch } : key === 'foreign' ? { path: '/elsewhere', branch: 'x' } : null)), busyIn: vi.fn(() => over.busy ?? false), dropWorktree: vi.fn(async () => {}) }
  const worktrees = { find: vi.fn((p: string) => (p === REC.path ? REC : undefined)), remove: vi.fn() }
  const scheduler = { all: vi.fn(() => []), add: vi.fn(() => []), remove: vi.fn(() => []), setEnabled: vi.fn(() => []), runNow: vi.fn(async () => []) }
  const git = vi.fn(async (_dir: string, args: string[]) => (args[0] === 'status' ? (over.dirty ? '?? x\n' : '') : ''))
  const confirm = vi.fn(async () => over.confirm ?? true)
  registerLaterIpc({ handle: (c, fn) => handlers.set(c, fn), manager, worktrees, scheduler: scheduler as never, agents: ['claude'], getWorkspaces: () => ['/a'], git, confirm })
  const call = (channel: string, ...args: unknown[]) => handlers.get(`wwg:${channel}`)!(...args)
  return { call, handlers, manager, worktrees, scheduler, git, confirm }
}

test('채널 목록', () => {
  expect([...setup().handlers.keys()].sort()).toEqual(['addSchedule', 'removeSchedule', 'removeWorktree', 'runScheduleNow', 'schedules', 'setScheduleEnabled'].map((n) => `wwg:${n}`))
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
