import { expect, test, vi } from 'vitest'
import { DEFAULT_TEAM } from '../shared/team-settings'
import type { FileDiff } from '../shared/types'
import { CONFIRM_EXTERNAL, registerIpc, replaceMessage } from './ipc'

const SESSION = '0a1b2c3d-1111-2222-3333-444455556666'

function setup(over: { needsConfirm?: boolean; confirm?: boolean; picked?: string | null; existing?: boolean } = {}) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const manager = {
    list: vi.fn(async () => []),
    knows: vi.fn((id: string) => id === 'omp-session-1'),
    open: vi.fn(async () => ({ key: 'k' })),
    openSubagent: vi.fn(async () => ({ key: 'sub' })),
    needsConfirm: vi.fn(() => over.needsConfirm ?? false),
    send: vi.fn(async () => {}),
    followup: vi.fn(async()=>null),
    interrupt: vi.fn(async () => {}),
    reconnect: vi.fn(async () => {}),
    unloadWorkers: vi.fn(),
    processSample: vi.fn(async () => null),
    answer: vi.fn(),
    removeAllowRule: vi.fn(async () => {}),
    models: vi.fn(async () => []),
    setModel: vi.fn(async () => {}),
    setEffort: vi.fn(async () => {}),
    setPermissionMode: vi.fn(async () => {}),
    setFastMode: vi.fn(async () => {}),
    picture: vi.fn(async () => ({ problem: 'missing' })),
    dirOf: vi.fn((key: string) => (key === 'k' ? '/a' : (() => { throw new Error('모르는 세션입니다') })())),
    setProvider: vi.fn(async () => {}),
    setAgent: vi.fn(),
  }
  const providers = {
    state: vi.fn(() => ({ providers: [], folders: {} })),
    save: vi.fn(async () => ({ providers: [], folders: {} })),
    remove: vi.fn(() => ({ providers: [], folders: {} })),
    setFolder: vi.fn(() => ({ providers: [], folders: {} })),
  }
  let dirs = ['/a']
  const setWorkspaces = vi.fn((next: string[]) => { dirs = next })
  const confirm = vi.fn(async () => over.confirm ?? true)
  const item = { kind: 'skill', name: 'pdf', summary: 'PDF를 읽는다', entry: 'SKILL.md', items: [], installedAt: 1, source: '/src/pdf' }
  const library = {
    list: vi.fn(() => [item]),
    peek: vi.fn(() => ({ item, existing: over.existing ? item : null })),
    install: vi.fn(() => item),
    remove: vi.fn(),
  }
  const readDiff = vi.fn(async (_dir: string, path: string): Promise<FileDiff> => ({ path, status: 'gone', lines: [], truncated: false }))
  registerIpc({
    handle: (channel, fn) => handlers.set(channel, fn),
    manager: manager as never,
    providers: providers as never,
    agents: [{ id: 'claude', name: 'Claude' }, { id: 'omp', name: 'Oh My Pi' }],
    getWorkspaces: () => dirs,
    setWorkspaces,
    pickFolder: async () => over.picked ?? null,
    confirm,
    library: library as never,
    pickLibraryFolder: async () => over.picked ?? null,
    reveal: vi.fn(),
    readDiff,
    usage: () => ({ folders: [], providers: [] }),
  })
  const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!(...args)
  return { call, handlers, manager, providers, setWorkspaces, confirm, library, readDiff }
}

test('WwgApi의 모든 메서드에 채널이 있다', () => {
  const { handlers } = setup()
  expect([...handlers.keys()].sort()).toEqual(
    ['addWorkspace', 'agents', 'answer', 'diff', 'discardImages', 'followup', 'importPicture', 'installLibrary', 'interrupt', 'library', 'models', 'open', 'openSubagent', 'picture', 'processSample', 'providers', 'reconnect', 'removeAllowRule', 'removeLibrary', 'removeProvider', 'removeWorkspace', 'revealLink', 'saveProvider', 'send', 'sessions', 'setAgent', 'setEffort', 'setFastMode', 'setFolderProvider', 'setModel', 'setPermissionMode', 'setProvider', 'stageImage', 'unloadWorkers', 'usage', 'workspaces'].map((n) => `wwg:${n}`),
  )
})

test('강도 변경은 기본 또는 32자 이내의 한 줄만 세션에 넘긴다', async () => {
  const { call, manager } = setup()
  for (const bad of [undefined, 1, {}, '', 'a\nb', 'a\r', 'a\u2028b', 'a'.repeat(33)]) {
    await expect(call('wwg:setEffort', 'k', bad)).rejects.toThrow('잘못된 요청')
  }
  await call('wwg:setEffort', 'k', null)
  await call('wwg:setEffort', 'k', 'a'.repeat(32))
  expect(manager.setEffort.mock.calls).toEqual([['k', null], ['k', 'a'.repeat(32)]])
})

test('기존 워크트리를 이어 쓰는 요청은 세션 키만 받는다', async () => {
  const { call, manager } = setup()
  await call('wwg:open', '/a', null, 'omp', { worktreeOf: 'k' })
  expect(manager.open).toHaveBeenCalledWith('/a', null, 'omp', { worktreeOf: 'k' })
  for (const options of [{ worktreeOf: 1 }, { worktreeOf: '' }, { worktreeOf: 'k', worktree: true }, { dir: '/b' }]) {
    await expect(call('wwg:open', '/a', null, 'omp', options)).rejects.toThrow('잘못된 요청')
  }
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

test('항상 허용 규칙 지우기는 문자열 인자만 넘긴다', async () => {
  const { call, manager } = setup()
  await expect(call('wwg:removeAllowRule', 'k', 7)).rejects.toThrow('잘못된 요청')
  expect(manager.removeAllowRule).not.toHaveBeenCalled()
  await call('wwg:removeAllowRule', 'k', 'rule-1')
  expect(manager.removeAllowRule).toHaveBeenCalledWith('k', 'rule-1')
  await call('wwg:answer', 'k', 'r1', { kind: 'allowAlways' })
  expect(manager.answer).toHaveBeenCalledWith('k', 'r1', { kind: 'allowAlways' })
})

test('스킬 설치는 고른 폴더를 설치하고, 같은 이름은 물어보고 바꾸며, 취소하면 null이다', async () => {
  const fresh = setup({ picked: '/src/pdf' })
  expect(await fresh.call('wwg:installLibrary')).toHaveLength(1)
  expect(fresh.library.install).toHaveBeenCalledWith('/src/pdf')
  expect(fresh.confirm).not.toHaveBeenCalled()

  const declined = setup({ picked: '/src/pdf', existing: true, confirm: false })
  expect(await declined.call('wwg:installLibrary')).toBeNull()
  expect(declined.confirm).toHaveBeenCalledWith(replaceMessage('pdf'))
  expect(declined.library.install).not.toHaveBeenCalled()

  const cancelled = setup({ picked: null })
  expect(await cancelled.call('wwg:installLibrary')).toBeNull()
  expect(cancelled.library.peek).not.toHaveBeenCalled()
})

test('없는 이름은 지우지 않는다', async () => {
  const { call, library } = setup()
  await expect(call('wwg:removeLibrary', 'ssh')).rejects.toThrow('잘못된 요청')
  await expect(call('wwg:removeLibrary', 3)).rejects.toThrow('잘못된 요청')
  expect(library.remove).not.toHaveBeenCalled()
  await call('wwg:removeLibrary', 'pdf')
  expect(library.remove).toHaveBeenCalledWith('pdf')
})

test('diff는 세션의 폴더에서 읽고, 문자열이 아니거나 모르는 세션이면 거부한다', async () => {
  const { call, readDiff } = setup()
  await expect(call('wwg:diff', 'k', 7)).rejects.toThrow('잘못된 요청')
  await expect(call('wwg:diff', ['k'], 'a.txt')).rejects.toThrow('잘못된 요청')
  await expect(call('wwg:diff', 'x', 'a.txt')).rejects.toThrow('모르는 세션입니다')
  expect(readDiff).not.toHaveBeenCalled()
  await call('wwg:diff', 'k', 'a.txt')
  expect(readDiff).toHaveBeenCalledWith('/a', 'a.txt')
})

test('이미지 목록은 모양이 맞을 때만 넘긴다', async () => {
  const { call, manager } = setup()
  await expect(call('wwg:send', 'k', '봐줘', [{ mediaType: 'text/html', data: 'aGk=' }])).rejects.toThrow('잘못된 요청')
  await expect(call('wwg:send', 'k', '봐줘', 'x')).rejects.toThrow('잘못된 요청')
  expect(manager.send).not.toHaveBeenCalled()
  const images = [{ mediaType: 'image/png', data: 'aGk=' }]
  expect(await call('wwg:send', 'k', '봐줘', images)).toBe(true)
  expect(manager.send).toHaveBeenLastCalledWith('k', '봐줘', images)
})

test('CLI 바꾸기 채널은 등록된 CLI만 받는다', async () => {
  const { call, manager } = setup()
  await expect(call('wwg:setAgent', 'k', 'nope')).rejects.toThrow('잘못된 요청')
  await expect(call('wwg:setAgent', 1, 'omp')).rejects.toThrow('잘못된 요청')
  expect(manager.setAgent).not.toHaveBeenCalled()
  await call('wwg:setAgent', 'k', 'omp')
  expect(manager.setAgent).toHaveBeenCalledWith('k', 'omp')
})

test('이미지 요청은 키와 경로를 검사하고 사용자가 눌러야 확인 창을 허용한다', async () => {
  const { call, manager } = setup()
  for (const args of [[null, 'x.png'], ['k', ''], ['k', 'x'.repeat(4100)], ['k', {}, false], ['k', 'x.png', 'yes']]) {
    await expect(call('wwg:picture', ...args)).rejects.toThrow('잘못된 요청')
  }
  await call('wwg:picture', 'k', 'x.png')
  expect(manager.picture).toHaveBeenLastCalledWith('k', 'x.png', undefined, false, undefined)
  await call('wwg:picture', 'k', '/tmp/y.png', 'thumbnail')
  expect(manager.picture).toHaveBeenLastCalledWith('k', '/tmp/y.png', undefined, true, undefined)
  await call('wwg:picture', 'k', '/tmp/y.png', true)
  expect(manager.picture).toHaveBeenLastCalledWith('k', '/tmp/y.png', expect.any(Function), false, undefined)
  await call('wwg:picture', 'k', 'y.png', 'thumbnail', 'answer')
  expect(manager.picture).toHaveBeenLastCalledWith('k', 'y.png', undefined, true, 'answer')
  await expect(call('wwg:picture', 'k', 'y.png', 'thumbnail', {})).rejects.toThrow('잘못된 요청')
})

test('대형 이미지 묶음은 개별 이진 첨부를 순서대로 보내고 한 번 사용한 번호는 폐기한다', async () => {
  const { call, manager } = setup()
  const a = Buffer.from('89504e470d0a1a0a00000000','hex')
  const b = Buffer.from('ffd8ff000000000000000000','hex')
  const one = await call('wwg:stageImage', a)
  const two = await call('wwg:stageImage', b)
  await expect(call('wwg:send', 'k', '중복', { tokens: [one,one] })).rejects.toThrow()
  await expect(call('wwg:send', 'k', '넘침', { tokens: Array(6).fill(one) })).rejects.toThrow()
  await expect(call('wwg:stageImage', Buffer.from('not an image'))).rejects.toThrow()
  await expect(call('wwg:stageImage', new Uint8Array(50 * 1024 ** 2 + 1))).rejects.toThrow('50MB')
  expect(manager.send).not.toHaveBeenCalled()
  expect(await call('wwg:send', 'k', '', { tokens: [two,one] })).toBe(true)
  expect(manager.send).toHaveBeenLastCalledWith('k', '', [
    { mediaType: 'image/jpeg', data: b.toString('base64') },
    { mediaType: 'image/png', data: a.toString('base64') },
  ])
  await expect(call('wwg:send', 'k', '', { tokens: [two] })).rejects.toThrow('다시')
  const other = await call('wwg:stageImage', a)
  await call('wwg:discardImages', [other])
  await expect(call('wwg:send', 'k', '', { tokens: [other] })).rejects.toThrow('다시')
  expect(manager.send).toHaveBeenCalledTimes(1)
})

test('외부 세션 이어가기를 취소한 경우 준비한 이미지는 전송하지 않는다', async () => {
  const { call, manager } = setup({ needsConfirm: true, confirm: false })
  const token = await call('wwg:stageImage', Buffer.from('89504e470d0a1a0a00000000','hex'))
  expect(await call('wwg:send', 'k', '초안', { tokens: [token] })).toBe(false)
  await expect(call('wwg:send', 'k', '초안', { tokens: [token] })).rejects.toThrow('다시')
  expect(manager.send).not.toHaveBeenCalled()
})

test('파일 링크는 세션에서 작업 폴더를 찾고 잘못된 입력을 거부한다', async () => {
  const { call, manager } = setup()
  await expect(call('wwg:revealLink', 'unknown', '/a')).rejects.toThrow('모르는 세션')
  await expect(call('wwg:revealLink', 'k', {})).rejects.toThrow('잘못된 요청')
  await expect(call('wwg:revealLink', 'k', 'javascript:bad')).resolves.toBe('invalid')
  expect(manager.dirOf).toHaveBeenCalledWith('k')
})

test('추가 대화는 정해진 동작과 올바른 추론 값만 허용한다',async () => {
  const { call,manager }=setup()
  await expect(call('wwg:followup','k','id','sendAll')).rejects.toThrow()
  await expect(call('wwg:send','k','x',undefined,'잘못된\n강도')).rejects.toThrow()
  expect(manager.send).not.toHaveBeenCalled()
  await call('wwg:send','k','추가',undefined,'high')
  expect(manager.send).toHaveBeenCalledWith('k','추가',[],false,undefined,'high')
  await call('wwg:followup','k','id','now')
  expect(manager.followup).toHaveBeenCalledWith('k','id','now')
  await call('wwg:followup','k','id','resend')
  expect(manager.followup).toHaveBeenCalledWith('k','id','resend')
})

test('웹 그림은 첨부를 취소하면 요청하지 않고 주소의 서명 쿼리를 확인창에 표시하지 않는다', async () => {
  const { call, confirm } = setup({ confirm: false })
  const ref = 'https://img.example.com/one.png?token=PRIVATE'
  await expect(call('wwg:importPicture', ref, 'attach')).resolves.toEqual({ problem: 'cancelled' })
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('img.example.com'))
  expect(confirm).not.toHaveBeenCalledWith(expect.stringContaining('PRIVATE'))
  for (const args of [[ref, 'file'], [null, 'attach'], [new Uint8Array(), 'file'], [new Uint8Array([1]), 'view']])
    await expect(call('wwg:importPicture', ...args)).rejects.toThrow('잘못된 요청')
  await expect(call('wwg:importPicture', 'file:///Users/example.png', 'view')).resolves.toEqual({ problem: 'imageAddress' })
})

test('다시 연결은 열린 세션 키 한 개만 받는다', async () => {
  const { manager, call } = setup()
  await expect(call('wwg:reconnect', { pid: 123 })).rejects.toThrow('잘못된 요청')
  await call('wwg:reconnect', 'k')
  expect(manager.reconnect.mock.calls).toEqual([['k']])
})

test('자원 진단은 세션 키만 받고 렌더러에서 PID나 명령을 넘길 수 없다', async () => {
  const { call, manager } = setup()
  await expect(call('wwg:processSample', { pid: 1 })).rejects.toThrow()
  await expect(call('wwg:processSample', 2)).rejects.toThrow()
  await call('wwg:processSample', 'k')
  expect(manager.processSample).toHaveBeenCalledExactlyOnceWith('k')
})

test('일반 전송은 구조가 맞는 팀 설정만 받으며 세션 키나 작업 배정표를 설정에 섞을 수 없다', async () => {
  const { call, manager } = setup()
  for (const bad of [{ key:'다른 세션' }, { board:{} }, { parallel:0 }, { parallel:5 }, { limit:3 }, { overrides:{ build:{ agent:'fake' } } }]) {
    await expect(call('wwg:send','k','요청',undefined,undefined,{ ...DEFAULT_TEAM, ...bad })).rejects.toThrow('자동 협업 설정')
  }
  expect(manager.send).not.toHaveBeenCalled()
  await call('wwg:send','k','내용',undefined,undefined,DEFAULT_TEAM)
  expect(manager.send).toHaveBeenCalledWith('k','내용',[],false,undefined,undefined,DEFAULT_TEAM)
})

test('종료된 담당자 화면 정리는 한정된 키 목록만 받는다',async () => {
  const { call, manager } = setup()
  for (const v of [null,'x',[],[''],[1],Array(65).fill('x'),['x'.repeat(2049)]])
    await expect(call('wwg:unloadWorkers',v)).rejects.toThrow()
  expect(manager.unloadWorkers).not.toHaveBeenCalled()
  await call('wwg:unloadWorkers',['a','b'])
  expect(manager.unloadWorkers).toHaveBeenCalledWith(['a','b'])
})
