import { expect, test, vi } from 'vitest'
import { CONFIRM_EXTERNAL, registerIpc } from './ipc'

const SESSION = '0a1b2c3d-1111-2222-3333-444455556666'

function setup(over: { needsConfirm?: boolean; confirm?: boolean; picked?: string | null } = {}) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const manager = {
    list: vi.fn(async () => []),
    knows: vi.fn((id: string) => id === 'omp-session-1'),
    open: vi.fn(async () => ({ key: 'k' })),
    needsConfirm: vi.fn(() => over.needsConfirm ?? false),
    send: vi.fn(async () => {}),
    interrupt: vi.fn(async () => {}),
    answer: vi.fn(),
    models: vi.fn(async () => []),
    setModel: vi.fn(async () => {}),
    setPermissionMode: vi.fn(async () => {}),
    setProvider: vi.fn(async () => {}),
  }
  const providers = {
    state: vi.fn(() => ({ providers: [], folders: {}, secretsAvailable: true })),
    save: vi.fn(async () => ({ providers: [], folders: {}, secretsAvailable: true })),
    remove: vi.fn(() => ({ providers: [], folders: {}, secretsAvailable: true })),
    setFolder: vi.fn(() => ({ providers: [], folders: {}, secretsAvailable: true })),
  }
  let dirs = ['/a']
  const setWorkspaces = vi.fn((next: string[]) => { dirs = next })
  const confirm = vi.fn(async () => over.confirm ?? true)
  registerIpc({
    handle: (channel, fn) => handlers.set(channel, fn),
    manager: manager as never,
    providers: providers as never,
    agents: [{ id: 'claude', name: 'Claude' }, { id: 'omp', name: 'Oh My Pi' }],
    getWorkspaces: () => dirs,
    setWorkspaces,
    pickFolder: async () => over.picked ?? null,
    confirm,
  })
  const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!(...args)
  return { call, handlers, manager, providers, setWorkspaces, confirm }
}

test('WwgApi의 모든 메서드에 채널이 있다', () => {
  const { handlers } = setup()
  expect([...handlers.keys()].sort()).toEqual(
    ['addWorkspace', 'agents', 'answer', 'interrupt', 'models', 'open', 'providers', 'removeProvider', 'removeWorkspace', 'saveProvider', 'send', 'sessions', 'setFolderProvider', 'setModel', 'setPermissionMode', 'setProvider', 'workspaces'].map((n) => `wwg:${n}`),
  )
})

test('등록하지 않은 폴더는 거부한다', async () => {
  const { call, manager } = setup()
  await expect(call('wwg:sessions', '/b')).rejects.toThrow('잘못된 요청')
  await expect(call('wwg:open', '/b', null)).rejects.toThrow('잘못된 요청')
  expect(manager.list).not.toHaveBeenCalled()
  expect(manager.open).not.toHaveBeenCalled()
  await call('wwg:sessions', '/a')
  await call('wwg:open', '/a', SESSION)
  expect(manager.list).toHaveBeenCalledWith('/a')
  expect(manager.open).toHaveBeenCalledWith('/a', SESSION)
})

test('세션 id 모양이 아니면 거부한다', async () => {
  const { call, manager } = setup()
  await expect(call('wwg:open', '/a', '../../etc/passwd')).rejects.toThrow('잘못된 요청')
  await expect(call('wwg:open', '/a', 7)).rejects.toThrow('잘못된 요청')
  expect(manager.open).not.toHaveBeenCalled()
})

test('허용하지 않은 모드는 거부한다', async () => {
  const { call, manager } = setup()
  await expect(call('wwg:setPermissionMode', 'k', 'bypassPermissions')).rejects.toThrow('잘못된 요청')
  expect(manager.setPermissionMode).not.toHaveBeenCalled()
  await call('wwg:setPermissionMode', 'k', 'plan')
  expect(manager.setPermissionMode).toHaveBeenCalledWith('k', 'plan')
})

test('문자열이 아닌 인자는 거부한다', async () => {
  const { call, manager } = setup()
  await expect(call('wwg:send', 123, {})).rejects.toThrow('잘못된 요청')
  await expect(call('wwg:answer', 'k', 'r1', { kind: '기타' })).rejects.toThrow('잘못된 요청')
  expect(manager.send).not.toHaveBeenCalled()
  expect(manager.answer).not.toHaveBeenCalled()
})

test('확인이 필요한 전송은 취소하면 보내지 않는다', async () => {
  const cancelled = setup({ needsConfirm: true, confirm: false })
  expect(await cancelled.call('wwg:send', 'k', '이어서')).toBe(false)
  expect(cancelled.confirm).toHaveBeenCalledWith(CONFIRM_EXTERNAL)
  expect(cancelled.manager.send).not.toHaveBeenCalled()

  const accepted = setup({ needsConfirm: true, confirm: true })
  expect(await accepted.call('wwg:send', 'k', '이어서')).toBe(true)
  expect(accepted.manager.send).toHaveBeenCalledWith('k', '이어서')

  const plain = setup()
  expect(await plain.call('wwg:send', 'k', '안녕')).toBe(true)
  expect(plain.confirm).not.toHaveBeenCalled()
})

test('폴더 추가는 고른 폴더를 저장하고 취소하면 그대로다', async () => {
  const picked = setup({ picked: '/b' })
  expect(await picked.call('wwg:addWorkspace')).toEqual(['/a', '/b'])
  expect(picked.setWorkspaces).toHaveBeenCalledWith(['/a', '/b'])
  expect(await picked.call('wwg:removeWorkspace', '/a')).toEqual(['/b'])

  const cancelled = setup({ picked: null })
  expect(await cancelled.call('wwg:addWorkspace')).toEqual(['/a'])
  expect(cancelled.setWorkspaces).not.toHaveBeenCalled()
})

test('새 세션의 에이전트는 등록된 것만, UUID가 아닌 세션 id는 목록에 나온 것만 받는다', async () => {
  const { call, manager } = setup()
  await expect(call('wwg:open', '/a', null, 'sh')).rejects.toThrow('잘못된 요청')
  expect(manager.open).not.toHaveBeenCalled()
  await call('wwg:open', '/a', null, 'omp')
  expect(manager.open).toHaveBeenLastCalledWith('/a', null, 'omp')
  await call('wwg:open', '/a', 'omp-session-1')
  expect(manager.open).toHaveBeenLastCalledWith('/a', 'omp-session-1')
})

test('프로바이더 채널은 문자열과 등록된 폴더만 받는다', async () => {
  const { call, manager, providers } = setup()
  await expect(call('wwg:setFolderProvider', '/b', 'p-1')).rejects.toThrow('잘못된 요청')
  await expect(call('wwg:removeProvider', 1)).rejects.toThrow('잘못된 요청')
  await expect(call('wwg:setProvider', 'k', {})).rejects.toThrow('잘못된 요청')
  expect(providers.setFolder).not.toHaveBeenCalled()
  expect(providers.remove).not.toHaveBeenCalled()
  expect(manager.setProvider).not.toHaveBeenCalled()
  await call('wwg:setFolderProvider', '/a', 'p-1')
  expect(providers.setFolder).toHaveBeenCalledWith('/a', 'p-1')
  await call('wwg:setProvider', 'k', 'p-1')
  expect(manager.setProvider).toHaveBeenCalledWith('k', 'p-1')
  const input = { name: 'OpenRouter', kind: 'custom', baseUrl: 'https://openrouter.ai/api', secret: 'sk-or-1234567890' }
  await call('wwg:saveProvider', input)
  expect(providers.save).toHaveBeenCalledWith(input)
})
