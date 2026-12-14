import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import type { GitInfo, WwgEvent } from '../shared/types'
import { createArchive } from './archive'
import { SESSION_BUSY, SessionManager, type Sdk } from './sessions'

const WS = '/repo'
const DAY = 86_400_000
const NO_GIT: GitInfo = { isRepo: false, branch: null, changes: [] }

function fakeRun() {
  let stop: () => void = () => {}
  const done = new Promise<void>((resolve) => (stop = resolve))
  return { close: vi.fn(() => stop()), interrupt: vi.fn(async () => {}), supportedModels: vi.fn(async () => []), setModel: vi.fn(async () => {}), setPermissionMode: vi.fn(async () => {}), getContextUsage: vi.fn(async () => ({ percentage: 0 })), async *[Symbol.asyncIterator]() { await done } }
}

function setup(now = { t: 100 }) {
  let stored = [{ sessionId: 's1', summary: '첫 세션', lastModified: 10 }, { sessionId: 's2', summary: '둘째 세션', lastModified: 20 }]
  const sdk = {
    query: vi.fn(() => fakeRun()),
    listSessions: vi.fn(async ({ dir }: { dir: string }) => (dir === WS ? stored : [])),
    getSessionMessages: vi.fn(async () => []),
    renameSession: vi.fn(async (id: string, title: string) => { stored = stored.map((s) => (s.sessionId === id ? { ...s, summary: title } : s)) }),
    deleteSession: vi.fn(async (id: string) => { stored = stored.filter((s) => s.sessionId !== id) }),
  }
  const events: WwgEvent[] = []
  const archive = createArchive(join(mkdtempSync(join(tmpdir(), 'wwg-manage-')), 'archive.json'))
  const manager = new SessionManager({ sdk: sdk as unknown as Sdk, env: {}, emit: (e) => events.push(e), readGit: async () => NO_GIT, archive, now: () => now.t })
  return { manager, sdk, events, archive, now }
}
const titles = async (m: SessionManager) => (await m.list(WS)).map((s) => s.title)

test('이름을 바꾸면 SDK에 맡기고, 빈 이름과 모르는 세션은 거절한다', async () => {
  const { manager, sdk } = setup()
  await expect(manager.rename('s1', '새 이름')).rejects.toThrow('모르는 세션입니다') // 목록에서 본 적이 없다
  await manager.list(WS)
  await manager.rename('s1', '  새 이름  ')
  expect(sdk.renameSession).toHaveBeenCalledWith('s1', '새 이름', { dir: WS })
  expect(await titles(manager)).toEqual(['새 이름', '둘째 세션'])
  await expect(manager.rename('s1', '   ')).rejects.toThrow('이름을 적어 주세요.')
})

test('보관하면 목록에서 빠지고 열려 있던 화면은 닫힌다. 되살리면 돌아온다', async () => {
  const { manager, events, archive, sdk } = setup()
  await manager.list(WS)
  const view = await manager.open(WS, 's1')
  manager.archive('s1')
  expect(events.at(-1)).toEqual({ type: 'gone', key: view.key })
  expect(await titles(manager)).toEqual(['둘째 세션'])
  expect(manager.archived()).toEqual([{ sessionId: 's1', agent: 'claude', dir: WS, title: '첫 세션', archivedAt: 100 }])
  expect(manager.knows('s1')).toBe(false) // 보관한 세션은 열 수 없다
  expect(sdk.deleteSession).not.toHaveBeenCalled()
  manager.restore('s1')
  expect(archive.all()).toEqual([])
  expect(await titles(manager)).toEqual(['첫 세션', '둘째 세션'])
})

test('실행 중인 세션은 보관하거나 지울 수 없다', async () => {
  const { manager, sdk } = setup()
  await manager.list(WS)
  const view = await manager.open(WS, 's1')
  await manager.send(view.key, '안녕')
  expect(() => manager.archive('s1')).toThrow(SESSION_BUSY)
  await expect(manager.remove('s1', async () => true)).rejects.toThrow(SESSION_BUSY)
  expect(sdk.deleteSession).not.toHaveBeenCalled()
})

test('영구 삭제는 확인을 받은 뒤 기록을 지운다. 취소하면 그대로 둔다', async () => {
  const { manager, sdk, events } = setup()
  await manager.list(WS)
  const view = await manager.open(WS, 's2')
  const ask = vi.fn(async (_message: string) => false)
  expect(await manager.remove('s2', ask)).toBe(false)
  expect(ask.mock.calls[0][0]).toContain('둘째 세션')
  expect(sdk.deleteSession).not.toHaveBeenCalled()
  expect(await manager.remove('s2', async () => true)).toBe(true)
  expect(sdk.deleteSession).toHaveBeenCalledWith('s2', { dir: WS })
  expect(events.at(-1)).toEqual({ type: 'gone', key: view.key })
  expect(await titles(manager)).toEqual(['첫 세션'])
  await expect(manager.remove('s2', async () => true)).rejects.toThrow('모르는 세션입니다')
})

test('보관한 세션도 바로 영구 삭제할 수 있다', async () => {
  const { manager, sdk, archive } = setup()
  await manager.list(WS)
  manager.archive('s1')
  expect(await manager.remove('s1', async () => true)).toBe(true)
  expect(sdk.deleteSession).toHaveBeenCalledWith('s1', { dir: WS })
  expect(archive.all()).toEqual([])
})

test('보관한 지 14일이 지난 세션은 묻지 않고 지운다', async () => {
  const { manager, sdk, now, archive } = setup()
  await manager.list(WS)
  manager.archive('s1')
  now.t += 5 * DAY
  manager.archive('s2')
  now.t += 9 * DAY // s1은 14일, s2는 9일
  expect(await manager.sweep()).toBe(1)
  expect(sdk.deleteSession.mock.calls).toEqual([['s1', { dir: WS }]])
  expect(archive.all().map((r) => r.sessionId)).toEqual(['s2'])
})

test('기록이 이미 없어 지우지 못해도 보관함에서는 뺀다', async () => {
  const { manager, sdk, now, archive } = setup()
  await manager.list(WS)
  manager.archive('s1')
  sdk.deleteSession.mockRejectedValueOnce(new Error('Session not found'))
  now.t += 14 * DAY
  expect(await manager.sweep()).toBe(0)
  expect(archive.all()).toEqual([])
})
