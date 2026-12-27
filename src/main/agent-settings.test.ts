import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test, vi } from 'vitest'
import { AGENT_PRESETS, createAgentStore, createSessionIndex, loadAgents } from './agents'
import type { SessionView } from '../shared/types'
import type { CliActivity } from '../shared/cli'
import { registerIpc } from './ipc'
import { registerLaterIpc } from './ipc-later'
import { SessionManager, type Sdk } from './sessions'
import { subagentOptions } from './subagent'

const fake = { name: '가짜 CLI', command: process.execPath, args: [fileURLToPath(new URL('./fixtures/fake-acp.mjs', import.meta.url))] }
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

function setup(existing?: unknown[]) {
  const dir = mkdtempSync(join(tmpdir(), 'wwg-cli-'))
  const file = join(dir, 'agents.json')
  if (existing) writeFileSync(file, JSON.stringify({ agents: existing }))
  const index = createSessionIndex(join(dir, 'sessions.json'))
  const path = [join(dir, '없는 폴더'), dir].join(delimiter)
  const agents = createAgentStore(file, path, index, { roots: { home: dir, prefixes: [] } })
  const manager = new SessionManager({
    sdk: {} as Sdk, get agents() { return agents.sdks }, env: { PATH: path }, emit: vi.fn(),
    readGit: async () => ({ isRepo: false, branch: null, changes: [] }),
  })
  cleanups.push(async () => {
    await manager.closeAll()
    rmSync(dir, { recursive: true, force: true })
  })
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const handle = (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn)
  const ask = vi.fn(async (_message: string, _yes: string) => true)
  const getWorkspaces = () => [dir]
  const add = vi.fn()
  let saved = { hidden: {} }
  const models = { get: () => saved, set: (next: typeof saved) => { saved = next } }
  registerIpc({ handle, manager, getWorkspaces, get agents() { return agents.choices } } as unknown as Parameters<typeof registerIpc>[0])
  registerLaterIpc({ handle, manager, agents, ask, models, getWorkspaces, scheduler: { add } } as unknown as Parameters<typeof registerLaterIpc>[0])
  const call = async (name: string, ...args: unknown[]) => handlers.get(`wwg:${name}`)!(...args)
  const custom = () => agents.all.find((a) => !AGENT_PRESETS.some((p) => p.id === a.id))!
  return { dir, file, index, path, agents, manager, ask, call, custom, add }
}

test('PATH에서 실행 가능한 파일만 찾고 다시 확인할 때 설치와 쓰기 기본값을 갱신한다', async () => {
  const { dir, call } = setup()
  const muse = join(dir, 'muse')
  writeFileSync(muse, '실행하지 않는 파일', { mode: 0o644 })
  mkdirSync(join(dir, 'agy'))
  expect(await call('agents')).toEqual([])
  chmodSync(muse, 0o755)
  expect(await call('agentSettings')).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'muse', installed: true, enabled: true }),
    expect.objectContaining({ id: 'antigravity', installed: false, enabled: false, login: 'agy acp --login' }),
    expect.objectContaining({ id: 'codex', login: 'codex login' }),
  ]))
  expect(await call('agents')).toMatchObject([{ id: 'muse' }])
  chmodSync(muse, 0o644)
  await call('agentSettings')
  expect(await call('agents')).toHaveLength(0)
})

test('기존 agents.json의 덮어쓰기와 직접 고른 쓰기를 다시 켜도 지킨다', async () => {
  const old = { ...fake, id: 'omp', approval: 'auto', subagent: true }
  const { call, file, path, index } = setup([old])
  expect(await call('agentSettings')).toContainEqual(expect.objectContaining({ id: 'omp', preset: true, enabled: true }))
  await call('setAgentEnabled', 'omp', false)
  await call('setAgentEnabled', 'muse', true)
  expect(loadAgents(file)).toContainEqual(old)
  expect(createAgentStore(file, path, index).enabled.map((a) => a.id)).toEqual(['muse'])
})

test('새 대화에 표시할 하네스를 한 번에 저장하고 잘못된 선택은 일부만 저장하지 않는다', async () => {
  const { dir, file, path, index, call } = setup()
  for (const command of ['claude', 'muse', 'omp']) writeFileSync(join(dir, command), '', { mode: 0o755 })
  await call('agentSettings')
  await call('setAgentEnabled', ['muse', 'omp'], false)
  expect(await call('agents')).toEqual([])
  await call('setAgentEnabled', ['claude', 'muse'], true)
  expect(createAgentStore(file, path, index, { roots: { home: dir, prefixes: [] } }).choices.map(a => a.id)).toEqual(['claude', 'muse'])
  const saved = readFileSync(file, 'utf8')
  for (const ids of [[], ['muse', 'muse'], ['muse', 'bogus'], ['muse', 1]]) {
    await expect(call('setAgentEnabled', ids, false)).rejects.toThrow('잘못된 요청')
  }
  await expect(call('setAgentEnabled', ['omp', 'hermes'], true)).rejects.toThrow('실행 파일')
  expect(readFileSync(file, 'utf8')).toBe(saved)
  expect(await call('agents')).toMatchObject([{id:'claude'}, {id:'muse'}])
})

test('Claude는 다른 CLI처럼 기본 꺼짐이고 스위치로 켜고 끈다', async () => {
  const { dir, call, agents } = setup()
  expect(agents.claudePath()).toBeUndefined()
  expect(await call('agentSettings')).toContainEqual(expect.objectContaining({ id: 'claude', installed: false, enabled: false }))
  await expect(call('setAgentEnabled', 'claude', true)).rejects.toThrow('Claude Code 실행 파일')
  const file = join(dir, 'claude')
  writeFileSync(file, '실행하지 않는 파일', { mode: 0o644 })
  expect(agents.claudePath()).toBeUndefined()
  chmodSync(file, 0o755)
  expect(agents.claudePath()).toBe(file)
  const settings = await call('agentSettings') as Array<{ id: string; preset: boolean; installed: boolean; enabled: boolean; login?: string }>
  expect(settings.find((c) => c.id === 'claude')).toMatchObject({ preset: true, installed: true, enabled: false, login: 'claude' })
  expect(await call('agents')).toEqual([])
  await call('setAgentEnabled', 'claude', true)
  expect(await call('agents')).toMatchObject([{ id: 'claude', name: 'Claude' }])
  chmodSync(file, 0o644)
  await call('agentSettings')
  expect(await call('agents')).toEqual([])
  chmodSync(file, 0o755)
  await call('agentSettings')
  expect(await call('agents')).toMatchObject([{ id: 'claude' }])
  await call('setAgentEnabled', 'claude', false)
  expect(await call('agents')).toEqual([])
})

test('더하기와 고치기의 잘못된 입력, 프리셋 변경과 모르는 id를 확인 전에 거절한다', async () => {
  const { call, ask } = setup([{ ...fake, id: 'old' }])
  for (const id of [undefined, 'old']) {
    for (const patch of [
      { name: ' ' }, { name: 'a\nb' }, { name: 'a'.repeat(61) }, { command: '' }, { command: 'a\tb' },
      { command: 'a\x7fb' }, { command: 'a'.repeat(201) }, { args: [1] }, { args: null },
      { args: ['a\u2028b'] }, { args: ['a\0b'] }, { args: ['a'.repeat(501)] }, { args: Array(33).fill('x') },
    ]) await expect(call('saveAgent', { ...fake, id, ...patch })).rejects.toThrow('잘못된 요청')
  }
  for (const id of ['claude', 'codex', 'none', null, 1]) {
    await expect(call('saveAgent', { ...fake, id })).rejects.toThrow('잘못된 요청')
    await expect(call('removeAgent', id)).rejects.toThrow('잘못된 요청')
  }
  await expect(call('setAgentEnabled', 'none', true)).rejects.toThrow('잘못된 요청')
  await expect(call('setAgentEnabled', 'old', 1)).rejects.toThrow('잘못된 요청')
  expect(ask).not.toHaveBeenCalled()
})

test('더하기와 고치기는 이름과 전체 명령을 묻고 취소하면 저장하지 않는다', async () => {
  const { call, ask, file, custom } = setup()
  const input = { name: '시험', command: 'gemini', args: ['--experimental-acp', '한 인자'] }
  ask.mockResolvedValueOnce(false)
  expect(await call('saveAgent', input)).toBe(false)
  expect(ask.mock.calls[0][0]).toMatch(/시험[\s\S]*gemini --experimental-acp .*한 인자/)
  expect(existsSync(file)).toBe(false)
  await call('saveAgent', { ...input, approval: 'auto', subagent: true })
  const { id } = custom()
  expect(id).toMatch(/^[a-z0-9-]{1,32}$/)
  expect(id).not.toBe('claude')
  expect(loadAgents(file)).toContainEqual({ ...input, id, approval: 'ask' })
  const before = readFileSync(file, 'utf8')
  ask.mockResolvedValueOnce(false)
  expect(await call('saveAgent', { ...fake, id })).toBe(false)
  expect(readFileSync(file, 'utf8')).toBe(before)
  expect(ask).toHaveBeenCalledTimes(3)
  await call('saveAgent', { ...fake, id, approval: 'auto' })
  expect(custom()).toEqual({ ...fake, id, approval: 'ask' })
  await call('removeAgent', id)
  expect(loadAgents(file)).toEqual(AGENT_PRESETS)
})

test('더한 CLI를 즉시 새 세션에서 쓰고 실행 중에는 고치거나 지울 수 없다', async () => {
  const { dir, call, custom, ask } = setup()
  await call('saveAgent', fake)
  const { id } = custom()
  expect(await call('agents')).toContainEqual(expect.objectContaining({ id }))
  const view = await call('open', dir, null, id) as SessionView
  await expect(call('removeAgent', id)).rejects.toThrow('실행 중')
  await call('send', view.key, '권한 확인')
  await vi.waitFor(() => expect(view.state).toBe('requires_action'))
  await expect(call('saveAgent', { ...fake, id })).rejects.toThrow('실행 중')
  await expect(call('removeAgent', id)).rejects.toThrow('실행 중')
  expect(ask).toHaveBeenCalledTimes(1)
})

test('IPC에서 두 로컬 ACP 하네스를 확인해도 활성화 상태와 대화 목록은 그대로다', async () => {
  const { dir, call } = setup([{ ...fake, id: 'one' }, { ...fake, id: 'two' }])
  await call('setAgentEnabled', ['one', 'two'], false)
  const report = await call('manageCli', 'checkSelected', ['two', 'one'])
  expect(report).toMatchObject({total: 2, results: [
    {id: 'two', state: 'connected', modelCount: 2},
    {id: 'one', state: 'connected', modelCount: 2},
  ]})
  expect(await call('cliActivity')).toEqual(report)
  expect(await call('agents')).toEqual([])
  expect(await call('sessions', dir)).toEqual([])
})

test('초기화와 JSON-RPC 응답이 손상되면 뒤의 정상 모델 목록으로 연결 성공을 만들지 않는다', async () => {
  const result = { protocolVersion:1, agentCapabilities:{} }
  const broken = [
    {}, { result:null }, { result:'bad' }, { result:[] }, { result:{} },
    { result:{ ...result, protocolVersion:2 } }, { result:{ ...result, agentCapabilities:[] } },
    { result, jsonrpc:'1.0' }, { result, error:'private-marker' }, { result, error:{ code:-32000, message:'secret' } },
  ]
  const defs = [...broken, { result }].map((reply, i) => ({
    ...fake, id:'rpc-' + i, args:[...fake.args, '', 'init-reply', JSON.stringify(reply)],
  }))
  const { call } = setup(defs)
  const report = await call('manageCli', 'checkSelected', defs.map(def => def.id)) as CliActivity
  expect(report.results.map(r => r.state)).toEqual([...broken.map(() => 'failed'), 'connected'])
  expect(JSON.stringify(report)).not.toMatch(/private-marker|secret/)
})

test('모델 연결 확인은 로그인 안내보다 ACP가 함께 보낸 HTTP 상태를 우선한다', async () => {
  const cases = [
    { error:{ code:503, message:'Not logged in (secret-test)' }, state:'failed', reason:'서비스' },
    { error:{ code:-32603, data:{ status:429 }, message:'Please log in (secret-test)' }, state:'failed', reason:'한도' },
    { error:{ code:-32603, data:{ statusCode:401 }, message:'remote response secret-test' }, state:'login', reason:'로그인' },
    { error:{ code:401, message:'missing access (secret-test)' }, state:'login', reason:'로그인' },
  ]
  const defs = cases.map(({ error }, i) => ({ ...fake, id:'status-' + i, args:[...fake.args,'','init-reply',JSON.stringify({error})] }))
  const { call } = setup(defs)
  const report = await call('manageCli','checkSelected',defs.map(d => d.id)) as CliActivity
  expect(report.results).toMatchObject(cases.map(c => ({ state:c.state, message:expect.stringContaining(c.reason) })))
  expect(JSON.stringify(report)).not.toContain('secret-test')
})

test('세션 생성 응답보다 먼저 온 모델 선택지도 해당 세션의 것만 검증한다', async () => {
  const defs = ['good', 'broken', 'absent', 'null'].map(kind => ({ ...fake, id:'early-' + kind, args:[...fake.args, '', 'early-updates', kind] }))
  const { call } = setup(defs)
  const report = await call('manageCli', 'checkSelected', defs.map(def => def.id)) as CliActivity
  expect(report.results).toMatchObject([{ state:'connected', modelCount:2 }, { state:'failed' }, { state:'failed' }, { state:'failed' }])
  expect(JSON.stringify(report)).not.toContain('unrelated-secret')
})

test('실제 ACP 연결에서 모델 미지원과 손상된 단일·그룹·기존 모델 응답을 구별한다', async () => {
  const modern = (options: unknown) => ({ configOptions: [{ id:'model', category:'model', type:'select', options }] })
  const valid = { value:'a', name:'A' }
  const broken = [
    { sessionId:'  ' }, { sessionId:'s\u001b[31m' }, { configOptions: {} }, { configOptions:[null] }, { configOptions:[{}] },
    { configOptions: [{ id:'model', category:false, type:'select', options:[valid] }] },
    { configOptions: [{ id:'model', name:{}, type:'select', options:[valid] }] },
    { configOptions: [...modern([valid]).configOptions, { id:'second', category:'model', type:'select', options:[null] }] },
    modern([{ value:'test\tprivate-marker' }]), modern([{ value:'v', description:[] }]),
    modern([{ group:false, options:[valid] }]), modern([{ group:'g', name:3, options:[valid] }]),
    modern([{ group:'g', value:'bad', options:[valid] }]),
    { configOptions: [{ category:'model', type:'select', options:[valid] }] },
    modern(null), modern([{ name:'값 없음' }]), modern([valid, null]),
    modern([valid,{ ...valid, name:'같은 값' }]), modern([{ group:'a',options:[valid] },{ group:'b',options:[valid] }]),
    { models:{ availableModels:[{ modelId:'a',name:'A' },{ modelId:'a',name:'B' }] } },
    { ...modern([valid]), models:{ availableModels:[{modelId:'a'},{modelId:'a'}] } },
    modern([{ value:'v', name:'name\u202emarker' }]), modern([{ value:'\u200b' }]),
    modern([{ value:'v', name:{ secret:'private-marker' } }]), modern([{ value:'\n' }]),
    modern([{ group:'opencode-go', options:[valid, { value:1 }] }]),
    modern([{ group:'g', options:'잘못된 목록' }]),
    { models: { availableModels:'오류' } }, { models:{ availableModels:[{ modelId:'ok' }, {}] } },
    { models: { availableModels:[{ modelId:'a', name:false }] } },
    { ...modern([valid]), models:{ availableModels:[null] } },
  ]
  const good = [{}, { configOptions: [] }, modern([]), { models:{ availableModels:[] } },
    modern([{ group:'g', options:[valid] }]), { models: { availableModels:[{ modelId:'a' }] } },
    { configOptions:[{ id:'unrelated', type:'toggle', category:'custom' }] },
    { configOptions:[{ id:'model', type:'select', options:[{ ...valid, description:null }] }] }]
  const defs = [...broken, ...good].map((body, i) => ({
    ...fake, id:'check-' + i, args:[...fake.args, '', 'model-reply', JSON.stringify(body)],
  }))
  const { call, dir } = setup(defs)
  const report = await call('manageCli', 'checkSelected', defs.map(def => def.id)) as CliActivity
  expect(report.results.map(r => r.state)).toEqual([
    ...broken.map(() => 'failed'), ...good.map(() => 'connected'),
  ])
  expect(report.results.slice(broken.length).map(r => r.modelCount)).toEqual([0,0,0,0,1,1,0,1])
  expect(JSON.stringify(report)).not.toContain('private-marker')
  expect(await call('sessions', dir)).toEqual([])
})

test('연결 확인 중 과도한 표준 출력은 모델이 있어도 실패하고 다른 CLI 확인은 이어 간다', async () => {
  const defs = [
    { ...fake, id:'too-large', args:[...fake.args, '', 'oversized-model'] },
    { ...fake, id:'other' },
  ]
  const { call } = setup(defs)
  const report = await call('manageCli','checkSelected',defs.map(def => def.id)) as CliActivity
  expect(report.results).toMatchObject([{ state:'failed' }, { state:'connected', modelCount:2 }])
})

test('끄면 새 세션·예약·하위 도구에서 빠지고 지난 세션 이어 하기와 연결 확인은 된다', async () => {
  const { dir, call, custom, agents, index, add } = setup()
  await call('saveAgent', fake)
  const { id } = custom()
  const schedule = { workspace: dir, agent: id, prompt: '확인', repeat: { kind: 'daily', time: '09:00' }, worktree: false }
  const tools = () => subagentOptions(agents.enabled, { mode: 'request', limit: 1, agents: { [id]: { enabled: true, role: '', model: '' } } }, { index, cwd: dir, env: {}, ask: vi.fn(), review: vi.fn() })
  await call('addSchedule', schedule)
  expect(add).toHaveBeenCalledWith(schedule)
  expect(Object.keys(tools().mcpServers!)).toEqual([id])
  index.touch({ agent: id, sessionId: 'fake-1', dir, title: '지난 질문', lastModified: 1 })
  await call('setAgentEnabled', id, false)
  expect(await call('agents')).toEqual([])
  await expect(call('open', dir, null, id)).rejects.toThrow('잘못된 요청')
  await expect(call('addSchedule', schedule)).rejects.toThrow('잘못된 요청')
  expect(tools()).toEqual({})
  expect(await call('cliModels', id, true)).toHaveLength(2)
  expect(await call('sessions', dir)).toMatchObject([{ agent: id, sessionId: 'fake-1' }])
  const view = await call('open', dir, 'fake-1') as SessionView
  await vi.waitFor(() => expect(view.entries).toContainEqual(expect.objectContaining({ text: '지난 답' })))
})

test('기존 하위 도구의 새 호출을 막고 진행 중인 작업이 끝나기 전까지 변경을 막는다', async () => {
  const { agents, custom, call } = setup()
  await call('saveAgent', fake)
  const def = custom()
  const finish = agents.beginDelegate(def)
  await expect(call('removeAgent', def.id)).rejects.toThrow('실행 중')
  finish()
  await call('setAgentEnabled', def.id, false)
  expect(() => agents.beginDelegate(def)).toThrow('꺼져')
  await call('setAgentEnabled', def.id, true)
  await call('saveAgent', { ...fake, id: def.id, name: '수정' })
  expect(() => agents.beginDelegate(def)).toThrow('바뀌')
})

test('고치기 확인 중에 실행이 시작되면 저장하지 않는다', async () => {
  const { agents, custom, call, ask } = setup()
  await call('saveAgent', fake)
  const def = custom()
  ask.mockImplementationOnce(async () => {
    agents.beginDelegate(def)
    return true
  })
  await expect(call('saveAgent', { ...fake, id: def.id, name: '수정' })).rejects.toThrow('실행 중')
  expect(custom()).toBe(def)
})

test('꺼 둔 CLI의 모델 선택은 다른 CLI의 설정을 저장해도 남는다', async () => {
  const { call } = setup()
  await call('setAgentEnabled', 'muse', false)
  await call('setAgentEnabled', 'omp', true)
  await call('setModelSettings', { hidden: { muse: ['a/one'] } })
  await call('setModelSettings', { hidden: { omp: ['b/two'] } })
  await call('setAgentEnabled', 'muse', true)
  expect(await call('modelSettings')).toEqual({ hidden: { muse: ['a/one'], omp: ['b/two'] } })
})

test('고친 명령으로 모델을 다시 읽고 지워도 CLI의 세션 색인은 건드리지 않는다', async () => {
  const { call, dir, index, custom } = setup()
  await call('saveAgent', fake)
  const { id } = custom()
  expect(await call('cliModels', id, false)).toHaveLength(2)
  await call('saveAgent', { ...fake, id, args: [...fake.args, join(dir, 'log'), 'empty'] })
  expect(await call('cliModels', id, false)).toEqual([])
  index.touch({ agent: id, sessionId: '기록', dir, title: '남길 질문', lastModified: 1 })
  await call('removeAgent', id)
  await expect(call('cliModels', id, true)).rejects.toThrow('잘못된 요청')
  expect(index.list(id, dir)).toMatchObject([{ title: '남길 질문' }])
})
