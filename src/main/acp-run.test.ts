import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test, vi } from 'vitest'
import sharp from 'sharp'
import { DSH_INLINE_BYTES } from '../shared/attachments'
import { WWG_VERSION } from '../shared/version'
import type { GitInfo, SessionView, WwgEvent } from '../shared/types'
import { DEFAULT_COMPACT } from '../shared/compaction'
import { acpSdk } from './acp'
import { createSessionIndex, type AgentDef } from './agents'
import { SessionManager, type Sdk } from './sessions'
import { createQueue } from './queue'
import { createUsageStore } from './usage'

// 가짜 ACP 에이전트를 실제 자식 프로세스로 띄워, 세션 관리부터 끝까지 지나가 본다
const FAKE = fileURLToPath(new URL('./fixtures/fake-acp.mjs', import.meta.url))
const NO_GIT: GitInfo = { isRepo: false, branch: null, changes: [] }
const dirs: string[] = []
const managers: SessionManager[] = []

afterEach(async () => {
  for (const m of managers.splice(0)) await m.closeAll()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function setup(def: Partial<AgentDef> = {}, confirmAccess?: (message:string, button:string) => Promise<boolean>) {
  const dir = mkdtempSync(join(tmpdir(), 'wwg-acp-'))
  dirs.push(dir)
  const index = createSessionIndex(join(dir, 'agent-sessions.json'))
  const usage = createUsageStore(join(dir, 'usage.json'))
  const events: WwgEvent[] = []
  const manager = new SessionManager({
    confirmAccess,
    sdk: {} as Sdk,
    compact: () => DEFAULT_COMPACT,
    usage,
    agents: { [def.id === 'deepseek' ? 'deepseek' : 'fake']: acpSdk({ id: 'fake', name: '가짜', command: process.execPath, args: [FAKE], ...def }, index) },
    env: Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined)),
    emit: (e) => events.push(e),
    readGit: vi.fn(async () => NO_GIT),
  })
  managers.push(manager)
  return { dir, manager, index, events, usage }
}

const lines = (view: SessionView) => view.entries.map((e) => (e.kind === 'tool' ? `${e.name}: ${e.result ?? '…'}` : `${e.kind}: ${e.text}`))

test('새 세션에서 대화하고, 권한은 이번 한 번만 허용하고, 목록에 남는다', async () => {
  const { dir, manager, index } = setup()
  const view = await manager.open(dir, null, 'fake')
  await manager.send(view.key, 'a.txt를 고쳐줘')
  await vi.waitFor(() => expect(view.pending).toHaveLength(1))
  expect(view.state).toBe('requires_action')
  expect(view.pending[0]).toMatchObject({ kind: 'permission', toolName: 'Edit', input: { path: 'a.txt' } })
  manager.answer(view.key, view.pending[0].id, { kind: 'allow' })
  await vi.waitFor(() => expect(view.state).toBe('idle'))
  expect(view.sessionId).toBe('fake-1')
  expect(view.usage).toBeNull()
  expect(view.contextPercent).toBeNull()
  // 되울려 온 사용자 글은 다시 그리지 않는다
  expect(lines(view)).toEqual(['user: a.txt를 고쳐줘', 'assistant: 고치겠습니다.', 'Edit: 고름: once'])
  expect(index.list('fake', dir)).toMatchObject([{ sessionId: 'fake-1', title: 'a.txt를 고쳐줘' }])
  expect((await manager.list(dir)).map((m) => [m.agent, m.sessionId])).toEqual([['fake', 'fake-1']])
})

test('ACP의 차례별 토큰과 누적 비용을 사용 CLI별로 한 번씩 세고 컨텍스트를 표시한다', async () => {
  const { dir, manager, usage } = setup()
  const view = await manager.open(dir, null, 'fake')
  for (const turn of [1, 2]) {
    await manager.send(view.key, '사용량')
    const total = { costUsd: 0.25 * turn, inputTokens: 11293 * turn, outputTokens: 5 * turn }
    await vi.waitFor(() => expect(view.usage).toEqual(total))
    expect(view.contextPercent).toBeCloseTo(5.649)
    expect(view.contextTokens).toEqual({ used: 11298, limit: 200000 })
    expect(view.turnUsage).toEqual({ inputTokens: 11293, outputTokens: 5, totalTokens: 11298, cachedTokens: 256 })
    expect(usage.report(Date.now()).providers).toEqual([{ id: 'fake', today: total, month: total }])
  }
  await manager.send(view.key, '죽어')
  await vi.waitFor(() => expect(view.state).toBe('error'))
  await manager.send(view.key, '사용량')
  await vi.waitFor(() => expect(view.usage?.inputTokens).toBe(33879))
  expect(usage.report(Date.now()).providers[0].today).toEqual({ costUsd: 0.75, inputTokens: 33879, outputTokens: 15 })
})

test('ACP를 다시 띄워도 금액 미제공과 무료를 구별하고 새 토큰만 더한다', async () => {
  const { dir, manager, usage } = setup()
  const view = await manager.open(dir, null, 'fake')
  await manager.send(view.key, '토큰만')
  await vi.waitFor(() => expect(view.usage).toEqual({ costUsd: null, inputTokens: 23, outputTokens: 2 }))
  for (const [prompt, inputTokens, outputTokens] of [['무료', 33, 3], ['사용량', 11326, 8]] as const) {
    await manager.send(view.key, '죽어')
    await vi.waitFor(() => expect(view.state).toBe('error'))
    await manager.send(view.key, prompt)
    const total = { costUsd: prompt === '무료' ? 0 : 0.25, inputTokens, outputTokens }
    await vi.waitFor(() => expect(view.usage).toEqual(total))
    expect(usage.report(Date.now()).folders).toEqual([{ id: dir, today: total, month: total }])
  }
})

test('저장된 사용량이 없는 ACP 세션은 이어 한 첫 차례의 토큰부터 합산한다', async () => {
  const { dir, manager, index, usage } = setup()
  index.touch({ agent: 'fake', sessionId: 'fake-1', dir, title: '지난 질문', lastModified: Date.now() })
  await manager.list(dir)
  const view = await manager.open(dir, 'fake-1')
  await manager.send(view.key, '사용량')
  await vi.waitFor(() => expect(view.usage?.inputTokens).toBe(11293))
  expect(usage.report(Date.now()).providers[0]?.today).toEqual({ costUsd: null, inputTokens: 11293, outputTokens: 5 })
  await manager.send(view.key, '사용량')
  await vi.waitFor(() => expect(view.usage?.inputTokens).toBe(22586))
  expect(usage.report(Date.now()).providers[0]?.today).toEqual({ costUsd: 0.25, inputTokens: 22586, outputTokens: 10 })
})

test('에이전트가 알려 준 모델 목록을 보이고, 고르면 에이전트에 전한다', async () => {
  const { dir, manager } = setup()
  const view = await manager.open(dir, null, 'fake')
  await manager.send(view.key, '고쳐줘')
  await vi.waitFor(() => expect(view.pending).toHaveLength(1))
  expect(view.model).toBe('a/one')
  expect(await manager.models(view.key)).toEqual([{ value: 'a/one', displayName: 'a/One', supportsAutoMode: false }, { value: 'b/two', displayName: 'b/Two', supportsAutoMode: false }])
  await manager.setModel(view.key, 'b/two')
  expect(view.model).toBe('b/two')
  await expect(manager.setModel(view.key, '없는/모델')).rejects.toThrow('모르는 모델')
  expect(view.model).toBe('b/two')
  manager.answer(view.key, view.pending[0].id, { kind: 'deny' })
  await vi.waitFor(() => expect(view.state).toBe('idle'))
})

function setupEffort(reply = '') {
  const dir = mkdtempSync(join(tmpdir(), 'wwg-effort-'))
  dirs.push(dir)
  const log = join(dir, 'calls')
  return { ...setup({ args: [FAKE, log, 'effort', reply] }), calls: () => readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) }
}

test.each([false, true])('세션 ID 확정 전에 받은 다른 대화의 내용은 추가하지 않는다 · 이어 열기 %s', async resume => {
  const { dir, manager, index } = setup({ args:[FAKE, '', 'early-updates'] })
  if (resume) {
    index.touch({ agent:'fake', sessionId:'fake-1', dir, title:'제목', lastModified:1 })
    await manager.list(dir)
  }
  const v = await manager.open(dir, resume ? 'fake-1' : null, 'fake')
  await manager.models(v.key)
  await manager.send(v.key, '토큰만')
  await vi.waitFor(() => expect(v.state).toBe('idle'))
  expect(JSON.stringify(v)).not.toContain('unrelated-secret')
  expect(v.model).toBe('a/one')
  if (resume) {
    expect(v.effort).toBe('xhigh')
    expect((await manager.models(v.key)).map(m => m.value)).toEqual(['a/one','b/two'])
  }
})

test('ACP 초기화를 기다려 강도를 바꾸고 기본으로 복원하며 미지원 모델에서는 지운다', async () => {
  const { dir, manager, calls } = setupEffort()
  const view = await manager.open(dir, null, 'fake')
  await manager.setEffort(view.key, 'deep')
  expect(view.effort).toBe('deep')
  expect(view.effortChoices.map((c) => c.value)).toEqual(['xhigh', 'deep'])
  await manager.setEffort(view.key, null)
  expect(view.effort).toBeNull()
  expect(calls().slice(2)).toMatchObject(['deep', 'xhigh'].map((value) => ({ method: 'session/set_config_option', sessionId: 'fake-1', configId: 'reasoning_effort', value })))
  await manager.setEffort(view.key, 'deep')
  await manager.setModel(view.key, 'b/two')
  expect(view).toMatchObject({ effort: null, effortChoices: [] })
  await expect(manager.setEffort(view.key, 'deep')).rejects.toThrow('잘못된 요청')
})

test.each(['null','empty','bad','missing','wrong','id','no-choice','duplicate'])('ACP가 바꾼 설정을 확인하지 않으면 모델이나 강도를 확정하지 않고 질문을 보존한다 · %s', async mode => {
  const log = mkdtempSync(join(tmpdir(),'wwg-config-'))
  dirs.push(log)
  const file = join(log,'calls')
  const { dir, manager } = setup({ args:[FAKE,file,'effort','set-' + mode] })
  const view = await manager.open(dir,null,'fake')
  await manager.models(view.key)
  await expect(manager.setModel(view.key,'b/two')).rejects.toThrow()
  expect(view).toMatchObject({ model:'a/one',effort:'xhigh' })
  await expect(manager.send(view.key,'보류할 글',[],false,undefined,'deep')).rejects.toThrow()
  expect(view).toMatchObject({ model:'a/one',effort:'xhigh', state:'idle' })
  expect(view.entries).toEqual([])
  expect(readFileSync(file,'utf8')).not.toContain('session/prompt')
})

test('모델 변경 중에 보낸 질문이 이전 모델 전용 강도를 이어받지 않고 설정 응답 후에만 도착한다', async () => {
  const { dir, manager, calls } = setupEffort()
  const view = await manager.open(dir,null,'fake')
  await manager.models(view.key)
  expect(view.effort).toBe('xhigh')
  const change = manager.setModel(view.key,'b/two')
  await manager.send(view.key,'토큰만')
  await manager.send(view.key,'실시간')
  await change
  expect(view).toMatchObject({ model:'b/two',effort:null })
  expect(view.outbox?.paused).toBeUndefined()
  await vi.waitFor(() => expect(!view.outbox && view.state === 'idle').toBe(true))
  expect(calls().slice(2).map(c => c.value ?? c.method)).toEqual(['b/two','session/prompt','session/prompt'])
  expect(view.entries.filter(e => e.kind === 'user').map(e => e.text)).toEqual(['토큰만','실시간'])
})

test('일괄 입력 직전 선택한 강도 변경이 확인된 뒤 한 번만 전송한다', async () => {
  const { dir, manager, calls } = setupEffort()
  const view = await manager.open(dir,null,'fake')
  await manager.models(view.key)
  const change = manager.setEffort(view.key,'deep')
  await manager.send(view.key,'실시간')
  await change
  await vi.waitFor(() => expect(!view.outbox && view.state === 'idle').toBe(true))
  expect(calls().slice(2).map(c => c.value ?? c.method)).toEqual(['deep','session/prompt'])
  expect(view.effort).toBe('deep')
})

test('강도 확인이 실패한 후속 질문은 재개를 연달아 눌러도 본문을 한 번만 전송한다', async () => {
  const { manager, dir, calls } = setupEffort('retry-effort')
  const view = await manager.open(dir, null, 'fake')
  await manager.models(view.key)
  await manager.send(view.key,'실시간')
  await manager.send(view.key,'토큰만',[],false,undefined,'deep')
  await vi.waitFor(() => expect(view.outbox?.paused).toContain('강도'))
  expect(view.outbox?.items).toMatchObject([{ preview:'토큰만',effort:'deep' }])
  expect(calls().filter(c => c.method === 'session/prompt')).toHaveLength(1)
  const id = view.outbox!.items[0].id
  const resume = () => manager.followup(view.key,id,'resume')
  const attempts = await Promise.allSettled([resume(),resume()])
  expect(attempts.map(r => r.status)).toEqual(['fulfilled','rejected'])
  await vi.waitFor(() => expect(!view.outbox && view.state === 'idle').toBe(true))
  expect(view.effort).toBe('deep')
  expect(view.entries.filter(e => e.kind === 'user').map(e => e.text)).toEqual(['실시간','토큰만'])
  expect(calls().slice(2).map(c => c.value ?? c.method)).toEqual(['session/prompt','deep','deep','session/prompt'])
})

test('ACP에서 기본 모델을 다시 골라도 처음 받은 기본 강도를 잊지 않는다', async () => {
  const { dir, manager, calls } = setupEffort()
  const view = await manager.open(dir, null, 'fake')
  await manager.setEffort(view.key, 'deep')
  await manager.setModel(view.key, '')
  await manager.setEffort(view.key, null)
  expect(calls().at(-1)).toMatchObject({ configId: 'reasoning_effort', value: 'xhigh' })
})

test('ACP 지난 세션의 강도를 읽고 실행이 종료된 뒤 고른 강도도 다음 글 전에 적용한다', async () => {
  const { dir, manager, index, calls } = setupEffort()
  index.touch({ agent: 'fake', sessionId: 'fake-1', dir, title: '지난 질문', lastModified: Date.now() })
  await manager.list(dir)
  const view = await manager.open(dir, 'fake-1')
  await vi.waitFor(() => expect(view.effort).toBe('xhigh'))
  await manager.send(view.key, '죽어')
  await vi.waitFor(() => expect(view.state).toBe('error'))
  await manager.setEffort(view.key, 'deep')
  await manager.send(view.key, '토큰만')
  await vi.waitFor(() => expect(view.state).toBe('idle'))
  expect(calls().slice(-2)).toMatchObject([{ method: 'session/set_config_option', value: 'deep' }, { method: 'session/prompt' }])
  expect(view.effort).toBe('deep')
})

test('새 세션은 열 때 띄워서, 첫 글을 보내기 전에 모델을 고를 수 있다', async () => {
  const { dir, manager } = setup()
  const view = await manager.open(dir, null, 'fake')
  await vi.waitFor(() => expect(view.model).toBe('a/one'))
  expect(view.state).toBe('idle')
  await manager.setModel(view.key, 'b/two')
  expect(view.model).toBe('b/two')
  expect(await manager.list(dir)).toEqual([]) // 글을 보내기 전에는 목록에 남기지 않는다
})

test('모델 목록을 알려 주지 않으면 그 에이전트의 설정에서 바꾸라고 한다', async () => {
  const { dir, manager, index } = setup()
  index.touch({ agent: 'fake', sessionId: 'fake-1', dir, title: '지난 질문', lastModified: Date.now() })
  await manager.list(dir)
  const view = await manager.open(dir, 'fake-1')
  await vi.waitFor(() => expect(view.entries).toHaveLength(2))
  expect(await manager.models(view.key)).toEqual([])
  await expect(manager.setModel(view.key, 'b/two')).rejects.toThrow('그 에이전트의 설정에서')
})

test('거절하면 거절 선택지를 고른다', async () => {
  const { dir, manager } = setup()
  const view = await manager.open(dir, null, 'fake')
  await manager.send(view.key, '고쳐줘')
  await vi.waitFor(() => expect(view.pending).toHaveLength(1))
  manager.answer(view.key, view.pending[0].id, { kind: 'deny' })
  await vi.waitFor(() => expect(view.state).toBe('idle'))
  expect(lines(view).at(-1)).toBe('Edit: 거절됨')
})

test('지난 세션을 열면 session/load로 기록을 받고, 프로세스가 죽은 뒤 이어 해도 기록이 겹치지 않는다', async () => {
  const { dir, manager, index } = setup()
  index.touch({ agent: 'fake', sessionId: 'fake-1', dir, title: '지난 질문', lastModified: Date.now() })
  await manager.list(dir)
  const view = await manager.open(dir, 'fake-1')
  await vi.waitFor(() => expect(lines(view)).toEqual(['user: 지난 질문', 'assistant: 지난 답']))
  expect(view.summary.goal).toBe('지난 질문')

  await manager.send(view.key, '죽어')
  await vi.waitFor(() => expect(view.state).toBe('error'))
  expect(view.entries.at(-1)).toMatchObject({ kind: 'error' })

  await manager.send(view.key, '고쳐줘')
  await vi.waitFor(() => expect(view.pending).toHaveLength(1))
  manager.answer(view.key, view.pending[0].id, { kind: 'allow' })
  await vi.waitFor(() => expect(view.state).toBe('idle'))
  expect(lines(view).filter((l) => l === 'user: 지난 질문')).toHaveLength(1)
  expect(lines(view).slice(-3)).toEqual(['user: 고쳐줘', 'assistant: 고치겠습니다.', 'Edit: 고름: once'])
})

test('명령이 없으면 설치를 확인하라는 오류가 된다', async () => {
  const { dir, manager } = setup({ command: 'wwg-없는-명령' })
  const view = await manager.open(dir, null, 'fake')
  await manager.send(view.key, '안녕')
  await vi.waitFor(() => expect(view.state).toBe('error'))
  const last = view.entries.at(-1)
  expect(last?.kind === 'error' && last.text).toContain('명령을 찾을 수 없습니다: wwg-없는-명령')
})

test('세션 없이 임시 폴더에서 ACP 모델만 묻고 글을 보내지 않으며 다시 읽기 전까지 기억한다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wwg-models-test-'))
  dirs.push(dir)
  const log = join(dir, 'calls')
  const { manager, events } = setup({ args: [FAKE, log] })
  const read = () => manager.cliModels('fake', false)
  const [first, second] = await Promise.all([read(), read()])
  expect(first.map((m) => m.value)).toEqual(['a/one', 'b/two'])
  expect(second).toEqual(first)
  expect(await read()).toEqual(first)
  const calls = () => readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  expect(calls().map((c) => c.method)).toEqual(['initialize', 'session/new'])
  expect(calls()[0].clientVersion).toBe(WWG_VERSION)
  expect(calls()[1].dir.startsWith(join(realpathSync(tmpdir()), 'wwg-models-'))).toBe(true)
  expect(calls()[1].cwd).toBe(calls()[1].dir)
  expect(existsSync(calls()[1].cwd)).toBe(false)
  expect(await manager.cliModels('fake', true)).toEqual(first)
  expect(calls().map((c) => c.method)).toEqual(['initialize', 'session/new', 'initialize', 'session/new'])
  expect(events).toEqual([])
})

test('ACP에서 모델을 고를 수 없는 경우와 로그인이 필요한 경우를 구별한다', async () => {
  const empty = setup({ args: [FAKE, '', 'empty'] })
  expect(await empty.manager.cliModels('fake', false)).toEqual([])
  const login = setup({ args: [FAKE, '', 'login'] })
  await expect(login.manager.cliModels('fake', false)).rejects.toThrow('로그인이 필요합니다')
})

test.each(['load-reply','resume'])('복원 응답이 요청한 세션과 맞지 않으면 대기 메시지를 보내지 않는다 · %s', async mode => {
  const dir = mkdtempSync(join(tmpdir(),'wwg-restore-'))
  dirs.push(dir)
  const replies = [{ sessionId:'foreign' }, { sessionId:null }, [], false, '', { sessionId:'original' }, null, {}]
  for (const [i, reply] of replies.entries()) {
    const log = join(dir, String(i) + '.log')
    const sdk = acpSdk({ id:'fake', name:'Fake', command:process.execPath, args:[FAKE,log,mode,JSON.stringify(reply)] },
      createSessionIndex(join(dir,'sessions.json')))
    const queue = createQueue<never>()
    const run = sdk.query({ prompt:queue.iterable, options:{ cwd:dir, env:{ PATH:process.env.PATH }, resume:'original' } })
    queue.push({ type:'user', message:{ role:'user', content:'토큰만' } } as never)
    queue.end()
    let error = ''
    try { for await (const _ of run) { /* 종료까지 소비 */ } }
    catch (err) { error = String(err) }
    finally { run.close() }
    const calls = readFileSync(log,'utf8').trim().split('\n').map(s => JSON.parse(s))
    const sent = calls.filter(c => c.method === 'session/prompt')
    const valid = reply === null || (typeof reply === 'object' && !Array.isArray(reply) &&
      (!('sessionId' in reply) || reply.sessionId === 'original'))
    expect(sent.map(c => c.sessionId), JSON.stringify(reply)).toEqual(valid ? ['original'] : [])
    if (valid) expect(error).toBe('')
    else expect(error).toContain('세션 복원')
  }
})

test('세션이 열리기 전의 도구 요청과 잘못된 세션 ID로 보낸 요청은 승인 대상에서 제외한다', async () => {
  for (const mode of ['permission','permission-ids']) {
    const { dir, manager } = setup({ args:[FAKE,'',mode], approval:'auto' })
    const view = await manager.open(dir, null, 'fake')
    await vi.waitFor(() => expect(view.health?.connection).toBe('connected'), { timeout:1200 })
    expect(view.pending).toEqual([])
    if (mode === 'permission-ids') {
      await manager.send(view.key, '확인')
      await vi.waitFor(() => expect(view.state).toBe('idle'))
      expect(lines(view)).toContain('assistant: cancelled,cancelled,cancelled,cancelled,cancelled,selected')
    }
  }
})

test('대화가 없는 상태에서 모델 설정 요청에 끼어든 권한 요청은 거절한다', async () => {
  const { dir, manager } = setup({ args:[FAKE,'','permission-idle'], approval:'auto' })
  const view = await manager.open(dir, null, 'fake')
  await vi.waitFor(() => expect(view.health?.connection).toBe('connected'))
  await manager.setModel(view.key, 'b/two')
  expect(view.pending).toEqual([])
})

test('같은 RPC 승인을 동시에 재전송해도 최초의 사용자 선택 하나만 전달한다', async () => {
  const { dir, manager } = setup({ args:[FAKE,'','permission-repeat'] })
  const view = await manager.open(dir, null, 'fake')
  for (const answer of ['allow','deny'] as const) {
    await manager.send(view.key, '동일')
    await vi.waitFor(() => expect(view.pending).toHaveLength(1))
    manager.answer(view.key, view.pending[0].id, { kind:answer })
    await vi.waitFor(() => expect(view.state).toBe('idle'))
    expect(lines(view).at(-1)).toBe(answer === 'allow' ? 'assistant: once' : 'assistant: no')
  }
  await manager.send(view.key, '충돌')
  await vi.waitFor(() => expect(view.state).toBe('idle'))
  expect(view.pending).toEqual([])
  expect(lines(view).at(-1)).toBe('assistant: cancelled')
})

test.each([null, false, 0, '', 'other-session','fake-1'])('명시된 응답 세션이 다르면 해당 결과와 사용량을 반영하지 않는다 · %j', async id => {
  const { dir, manager } = setup({ args:[FAKE,'','prompt-session',JSON.stringify(id)] })
  const view = await manager.open(dir, null, 'fake')
  await manager.send(view.key,'확인')
  await vi.waitFor(() => expect(view.state).toBe('idle'))
  if (id === 'fake-1') expect(view.usage).toMatchObject({ inputTokens:123, outputTokens:45 })
  else {
    expect(view.usage).toBeNull()
    expect(lines(view).join(' ')).toContain('응답의 세션')
  }
})

test('자동 허용 CLI도 모델 목록만 읽을 때는 도구 사용을 허용하지 않는다', async () => {
  const { manager } = setup({ args: [FAKE, '', 'permission'], approval: 'auto' })
  expect(await manager.cliModels('fake', false)).toHaveLength(2)
})

test('Codex 기록을 불러올 때 화면에는 이미지 참조와 목표 하나만 보내고 같은 대화를 이어 간다', async () => {
  const { manager, dir, index, events } = setup({ args: [FAKE, '', 'replay-images'] })
  const sessionId = 'image-replay'
  index.touch({ agent: 'fake', sessionId, dir, title: '비교', lastModified: 0 })
  await manager.list(dir)
  const view = await manager.open(dir, sessionId)
  await vi.waitFor(() => expect(view.entries.at(-1)).toMatchObject({ kind: 'assistant', text: '지난 답' }))
  const first = view.entries[0]
  if (first.kind !== 'user') throw new Error('사용자 메시지가 없습니다.')
  expect(first.text.length).toBe('지난 질문'.length)
  expect(first).toMatchObject({ text: '지난 질문', images: 2 })
  expect(first.previews).toHaveLength(2)
  expect(view.summary.goal).toBe('지난 질문')
  expect(events.filter(e => e.type === 'patch' && e.patch.summary)).toHaveLength(1)
  expect(view.entries.filter(e => e.kind === 'tool' && e.result === '읽음')).toHaveLength(8)
  const wire = JSON.stringify(events)
  expect(wire.length).toBeLessThan(16_384)
  expect(wire).not.toContain('base64,')
  for (const [i, ref] of first.previews!.entries()) {
    expect(ref).toMatch(/^attachment:/)
    const picture = await manager.picture(view.key, ref)
    if (!('data' in picture)) throw new Error('이미지를 다시 읽지 못했습니다.')
    expect(picture.data === 'data:image/png;base64,' + ['YWJj', 'ZGVm'][i].repeat(65536)).toBe(true)
  }
  await manager.send(view.key, '토큰만')
  await vi.waitFor(() => expect(view.turnUsage?.totalTokens).toBe(25))
  expect(view.sessionId).toBe(sessionId)
  expect(view.entries.filter(e => e.kind === 'user')).toHaveLength(2)
})

test('DeepSeek처럼 resume만 지원하면 원래 세션과 모델·강도를 복원하고 기록 표시 한계를 알린다', async () => {
  const { dir, manager, index } = setup({ args: [FAKE, '', 'resume'] })
  index.touch({ agent: 'fake', sessionId: 'existing-id', dir, title: '기존', lastModified: 0 })
  await manager.list(dir)
  const view = await manager.open(dir, 'existing-id')
  expect((await manager.models(view.key)).map((m) => m.value)).toEqual(['a/one', 'b/two'])
  expect(view).toMatchObject({ sessionId: 'existing-id', model: 'a/one', effort: 'xhigh' })
  expect(lines(view)[0]).toContain('이전 대화')
  await manager.send(view.key, '토큰만')
  await vi.waitFor(() => expect(view.usage?.inputTokens).toBe(23))
  expect(index.list('fake', dir).map((s) => s.sessionId)).toEqual(['existing-id'])
})

test('load와 resume이 모두 있으면 기록을 받고, 둘 다 없으면 빈 세션으로 바꾸지 않는다', async () => {
  for (const mode of ['both', 'unsupported']) {
    const { dir, manager, index } = setup({ args: [FAKE, '', mode] })
    index.touch({ agent: 'fake', sessionId: 'existing-id', dir, title: '기존', lastModified: 0 })
    await manager.list(dir)
    const view = await manager.open(dir, 'existing-id')
    await vi.waitFor(() => expect(lines(view)[0]).toContain(mode === 'both' ? '지난 질문' : '이어 하기를 지원하지 않습니다'))
    expect(view.sessionId).toBe('existing-id')
  }
})

test.each(['compact','native'])('메인·위임 세션의 400k 경계와 명령 제공 여부 · %s', async (mode) => {
  const { manager, dir, index } = setup({ args: [FAKE, '', mode] })
  const v = await manager.open(dir, null, 'fake', { delegated: mode === 'compact' })
  const say = async (text: string) => {
    await manager.send(v.key, text)
    await vi.waitFor(() => expect(lines(v)).toContain('assistant: 받음 ' + text))
  }
  await say('경계 전')
  await say('경계 도달')
  expect(lines(v)).not.toContain('assistant: 받음 /compact')
  await say('다음 질문')
  expect(lines(v).filter((t) => t === 'assistant: 받음 /compact')).toHaveLength(mode === 'compact' ? 1 : 0)
  expect(!!index.list('fake', dir)[0].subagent).toBe(mode === 'compact')
  expect(!!v.subagent).toBe(mode === 'compact')
  expect(!!v.compacting).toBe(false)
})

test('HTTP MCP 지원 CLI로 열어도 위임 서버를 넣지 않고 입력을 그대로 전달한다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wwg-local-acp-'))
  dirs.push(dir)
  const log = join(dir, 'calls')
  const { manager } = setup({ args: [FAKE, log, 'supportsHttp'] })
  const view = await manager.open(dir, null, 'fake')
  await manager.send(view.key, '/dot 문서 검토')
  await vi.waitFor(() => expect(lines(view)).toContain('assistant: 받은 글 /dot 문서 검토'))
  const calls = readFileSync(log, 'utf8').trim().split('\n').map((s) => JSON.parse(s))
  expect(calls.find((c) => c.method === 'session/new').mcpServers).toEqual([])
  expect(view).not.toHaveProperty('dotDelegation')
})

test.each(['빈 토큰 보고', '합계 토큰 보고'])('최종 사용량이 불완전해도 텍스트 계측기가 앞서 받은 수치를 지우지 않는다 · %s', async prompt => {
  const { dir, manager, usage, events } = setup()
  const view = await manager.open(dir, null, 'fake')
  await manager.send(view.key, prompt)
  await vi.waitFor(() => expect(view.state).toBe('idle'))
  const estimated = prompt === '빈 토큰 보고'
  expect(view.turnUsage).toEqual({ inputTokens:23, outputTokens:7, totalTokens:30, cachedTokens:3 })
  expect(view.turnUsageInterim).toBe(estimated)
  expect(view.turnLive).toMatchObject({ phase:'done', estimated })
  expect(view.turnLive?.outputTokens).toBeGreaterThan(0)
  if (!estimated) expect(view.turnLive?.outputTokens).toBe(7)
  const reports = events.flatMap(e => e.type === 'patch' && e.key === view.key && e.patch.turnUsage ? [e.patch.turnUsage] : [])
  expect(reports.every(r => r.outputTokens === 7)).toBe(true)
  expect(usage.report(Date.now()).providers[0].today).toEqual({ inputTokens:23, outputTokens:7, costUsd:null })
})

test('응답 중 보고된 컨텍스트와 토큰을 즉시 표시하고 최종값만 저장하며 다음 전송 때 초기화한다', async () => {
  const { dir, manager, usage, events } = setup()
  const view = await manager.open(dir, null, 'fake')
  await manager.send(view.key, '실시간')
  const first = view.turnId
  expect(first).toBeTruthy()
  await vi.waitFor(() => expect(view.state).toBe('idle'))
  const patches = events.flatMap(e => e.type === 'patch' && e.key === view.key ? [e.patch] : [])
  const index = patches.findIndex(p => p.turnUsage?.totalTokens === 23)
  expect(index).toBeGreaterThanOrEqual(0)
  expect(patches.some(p => p.turnUsage?.totalTokens === 9001)).toBe(false)
  expect(patches[index].turnUsageInterim).toBe(true)
  expect(patches.findIndex(p => p.turnUsage?.totalTokens === 28)).toBeGreaterThan(index)
  expect(view.turnUsageInterim).toBe(false)
  expect(patches.findIndex(p => p.contextTokens?.used === 123456)).toBeLessThan(patches.findIndex(p => p.usage?.outputTokens === 8))
  expect(view.contextTokens).toEqual({ used: 123456, limit: 1000000 })
  expect(view.turnUsage).toEqual({ inputTokens: 20, outputTokens: 8, totalTokens: 28, thoughtTokens: 3 })
  expect(usage.report(Date.now()).providers[0].today).toEqual({ inputTokens: 20, outputTokens: 8, costUsd: null })
  await manager.send(view.key, '토큰만')
  expect(view.turnId).not.toBe(first)
  expect(view.turnUsage).toBeNull()
  await vi.waitFor(() => expect(view.turnUsage?.totalTokens).toBe(25))
  expect(view.usage).toMatchObject({ inputTokens: 43, outputTokens: 10 })
  expect(view.contextReport?.turn).toBe(first)
})

const attachedPng = { mediaType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAAAA1BMVEVqWs7esilFAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAGUlEQVRIie3BgQAAAADDoPlT3+AEVQEA0DEJMAAByFz+gAAAAABJRU5ErkJggg==' }

test('일반 대화에서 초기화 직후 글과 이미지 여러 장, 이미지만 있는 요청을 순서대로 보낸다', async () => {
  const { manager, dir } = setup({ args: [FAKE, '', 'images'] })
  const view = await manager.open(dir, null, 'fake')
  await manager.send(view.key, '비교해줘', [attachedPng, { mediaType: 'image/gif', data: 'R0lGODlh' }])
  const echoed = 'image/png:' + attachedPng.data.length + ':iVBORw0KGg'
  await vi.waitFor(() => expect(lines(view)).toEqual(['user: 비교해줘', 'assistant: 비교해줘 | ' + echoed + ' | image/gif:8:R0lGODlh']))
  expect(view.imageInput).toBe(true)
  const first = view.entries[0]
  if (first.kind !== 'user') throw new Error()
  expect(first.images).toBe(2)
  expect(first.previews).toHaveLength(2)
  expect(await manager.picture(view.key, first.previews![0])).toEqual({ data: 'data:image/png;base64,' + attachedPng.data })
  await manager.send(view.key, '', [attachedPng])
  await vi.waitFor(() => expect(lines(view).slice(2)).toEqual(['user: ', 'assistant: ' + echoed]))
})

test('이미지 블록을 받지 않는 CLI도 대화 안에서 선택한 이미지만 파일로 받아 열 수 있다', async () => {
  const { manager, dir } = setup({ args: [FAKE, '', 'files'] })
  const view = await manager.open(dir, null, 'fake')
  await manager.send(view.key, '제목', [attachedPng, attachedPng])
  await vi.waitFor(() => expect(view.entries).toHaveLength(2))
  expect(view.imageInput).toBe(false)
  expect(view.entries[0]).toMatchObject({ text: '제목', images: 2 })
  const [reply, ...files] = lines(view)[1].split('\n\n첨부 이미지 파일 ')
  expect(reply).toBe('assistant: 제목')
  expect(files).toHaveLength(2)
  expect(new Set(files).size).toBe(2)
  for (const file of files) {
    expect(file.startsWith(dir)).toBe(false)
    expect(readFileSync(file).toString('base64')).toBe(attachedPng.data)
  }
  await manager.closeAll()
  expect(files.some(path => existsSync(path))).toBe(false)
})

test('잘못된 이미지로 파일 사본 생성이 실패해도 대화에 전송 기록을 추가하지 않는다', async () => {
  const { manager, dir } = setup({ args: [FAKE, '', 'files'] })
  const view = await manager.open(dir, null, 'fake')
  await expect(manager.send(view.key, '저장 전', [attachedPng, { ...attachedPng, data: 'aGk=' }])).rejects.toThrow('이미지 파일 형식')
  expect(view.entries).toHaveLength(0)
  expect(view.state).toBe('idle')
})

test('첫 질문의 추론 강도를 바꾸는 동안 연달아 보낸 질문이 앞서지 않는다', async () => {
  const { dir, manager, calls } = setupEffort()
  const v = await manager.open(dir, null, 'fake')
  await manager.models(v.key)
  const first = manager.send(v.key, '실시간', [], false, undefined, 'deep')
  const second = manager.send(v.key, '토큰만', [], false, undefined, 'xhigh')
  expect((await Promise.allSettled([first, second])).map(r => r.status)).toEqual(['fulfilled', 'fulfilled'])
  await vi.waitFor(() => expect(v.state === 'idle' && !v.outbox).toBe(true))
  expect(v.entries.filter(e => e.kind === 'user').map(e => e.text)).toEqual(['실시간', '토큰만'])
  expect(calls().slice(2).map(c => c.value ?? c.method)).toEqual(['deep', 'session/prompt', 'xhigh', 'session/prompt'])
})

test('추론 강도 변경 중 전송을 중단하면 다음 글은 선택한 강도로 보관하고 재개 시 한 번만 보낸다', async () => {
  const { dir, manager, calls } = setupEffort()
  const v = await manager.open(dir, null, 'fake')
  await manager.models(v.key)
  const first = expect(manager.send(v.key, '준비 중', [], false, undefined, 'deep')).rejects.toThrow('중단')
  const next = manager.send(v.key, '토큰만')
  expect(manager.isActive(v.key)).toBe(true)
  expect(v.outbox?.items.map(i => i.effort)).toEqual(['deep'])
  await manager.interrupt(v.key)
  await Promise.all([first, next])
  expect(calls().some(c => c.method === 'session/prompt')).toBe(false)
  expect(v.outbox?.paused).toContain('중단')
  await manager.followup(v.key, v.outbox!.items[0].id, 'resume')
  await vi.waitFor(() => expect(v.state === 'idle' && !v.outbox).toBe(true))
  expect(calls().slice(2).map(c => c.value ?? c.method)).toEqual(['deep', 'session/prompt'])
  expect(v.entries.filter(e => e.kind === 'user').map(e => e.text)).toEqual(['토큰만'])
})

test('응답 중 추가한 글마다 강도를 보관하고 앞선 결과 이후에만 CLI 설정과 전송을 순서대로 실행한다', async () => {
  const { dir, manager, calls } = setupEffort()
  const view = await manager.open(dir, null, 'fake')
  await manager.models(view.key)
  await manager.send(view.key,'실시간')
  const turn = view.turnId
  await manager.send(view.key,'토큰만',[],false,undefined,'deep')
  await manager.send(view.key,'토큰만',[],false,undefined,'xhigh')
  expect(view.outbox?.items.map(item=>item.effort)).toEqual(['deep','xhigh'])
  expect(view.turnId).toBe(turn)
  expect(view.entries.filter(e=>e.kind==='user')).toHaveLength(1)
  expect(view.effort).toBe('xhigh')
  await expect(manager.send(view.key,'안 됨',[],false,undefined,'unknown')).rejects.toThrow('추론 강도')
  expect(calls().some(c=>c.method==='session/set_config_option')).toBe(false)
  await vi.waitFor(()=>expect(view.state==='idle' && !view.outbox).toBe(true))
  expect(view.turnId).not.toBe(turn)
  expect(view.effort).toBe('xhigh')
  expect(view.entries.filter(e=>e.kind==='user').map(e=>e.text)).toEqual(['실시간','토큰만','토큰만'])
  expect(view.turnUsage?.totalTokens).toBe(25)
  expect(calls().filter(c=>['session/set_config_option','session/prompt'].includes(c.method)).map(c=>c.value??c.method)).toEqual([
    'session/prompt','deep','session/prompt','xhigh','session/prompt',
  ])
})

test('보류 중인 후속 메시지는 수정·취소할 수 있고 재개하기 전까지 보내지 않는다', async () => {
  const { dir, manager, calls } = setupEffort()
  const v = await manager.open(dir,null,'fake')
  await manager.models(v.key)
  await manager.send(v.key,'실시간')
  for (const text of ['보존해 둘 글','수정할 글','삭제할 글']) await manager.send(v.key,text,[],false,undefined,'deep')
  const ids = v.outbox!.items.map(q=>q.id)
  await manager.followup(v.key,ids[0],'pause')
  await vi.waitFor(()=>expect(v.state).toBe('idle'))
  expect(calls().filter(c=>c.method==='session/prompt')).toHaveLength(1)
  expect(await manager.followup(v.key,ids[1],'edit')).toEqual({text:'수정할 글',effort:'deep'})
  await manager.followup(v.key,ids[2],'remove')
  await expect(manager.followup(v.key,ids[2],'remove')).rejects.toThrow()
  expect(v.outbox!.items.map(q=>q.preview)).toEqual(['보존해 둘 글'])
  await manager.followup(v.key,ids[0],'resume')
  await vi.waitFor(()=>expect(v.outbox).toBeUndefined())
  expect(v.effort).toBe('deep')
  expect(v.entries.filter(e=>e.kind==='user').map(e=>e.text)).toEqual(['실시간','보존해 둘 글'])
})

test('이전 ACP 모델 목록을 쓰는 CLI도 세션 내에서 모델을 바꾼다', async () => {
  const { dir, manager } = setup({ args:[FAKE,'','legacy-models'] })
  const view = await manager.open(dir,null,'fake')
  await vi.waitFor(() => expect(view.model).toBe('a/one'))
  expect((await manager.models(view.key)).map(m=>m.value)).toEqual(['a/one','b/two'])
  await manager.setModel(view.key,'b/two')
  expect(view.model).toBe('b/two')
})

test('ACP 세션 모드가 있는 에이전트는 계획 모드로 바꾸고, 없는 에이전트는 모드를 바꿀 수 없다', async () => {
  const { dir, manager } = setup({ args: [FAKE, '', 'modes'] })
  const view = await manager.open(dir, null, 'fake')
  await vi.waitFor(() => expect(view.sessionId).toBe('fake-1'))
  expect(view.permissionMode).toBe('default')
  expect(view.planMode).toBe(true)
  await manager.setPermissionMode(view.key, 'plan')
  expect(view.permissionMode).toBe('plan')
  await manager.setPermissionMode(view.key, 'default')
  expect(view.permissionMode).toBe('default')
  const plain = setup()
  const other = await plain.manager.open(plain.dir, null, 'fake')
  await vi.waitFor(() => expect(other.sessionId).toBe('fake-1'))
  expect(other.planMode).toBe(false)
  await expect(plain.manager.setPermissionMode(other.key, 'plan')).rejects.toThrow('권한 모드는 그 에이전트의 설정에서 바꿉니다')
})

test('한 번 묻고 버리는 임시 질의는 ACP 세션 목록에 남기지 않는다', async () => {
  const { dir, manager, index } = setup()
  const answer = await manager.ask('팀을 구성해줘', { dir, agent: 'fake' })
  expect(answer).toContain('고치겠습니다.')
  expect(index.list('fake', dir)).toEqual([])
})

test('자동 허용 ACP를 검토자로 실행해도 편집 요청을 거절한다', async () => {
  const { dir, manager } = setup({ approval: 'auto' })
  const view = await manager.open(dir, null, 'fake', { delegated: true, reviewOnly: true })
  manager.holdForTeam(view.key, 'team')
  await manager.send(view.key, '검토', [], false, { id: 'team', stage: 'review', instructions: '읽기 전용' })
  await vi.waitFor(() => expect(view.state).toBe('idle'))
  expect(lines(view).at(-1)).toBe('Edit: 거절됨')
  expect(view.pending).toHaveLength(0)
  await manager.releaseTeam('team')
})

test('실제 ACP 자식 프로세스로 리드 → 독립 구현 2건 → 작업 전후 검토와 테스트 → 리드 보고를 완료한다', async () => {
  const { Desk } = await import('./desk')
  const root = mkdtempSync(join(tmpdir(), 'wwg-team-cli-'))
  dirs.push(root)
  const index = createSessionIndex(join(root, 'index.json'))
  const fake = acpSdk({ id: 'fake', name: '팀 테스트', command: process.execPath, args: [FAKE, '', 'team'] }, index)
  let desk: InstanceType<typeof Desk>
  const manager = new SessionManager({
    sdk: {} as Sdk, agents: { fake }, env: { PATH: process.env.PATH ?? '' }, readGit: async () => NO_GIT,
    emit: e => desk?.observe(e), turnEnded: (key, error) => desk.result(key, error),
  })
  managers.push(manager)
  desk = new Desk({ root, manager, agents: () => ['fake'], folders: () => [root], notify: vi.fn(), emit: vi.fn() })
  const leader = await manager.open(root, null, 'fake')
  const role = { ...desk.roles[1], model: 'b/two' }
  const team = desk.collaborate({ type: 'team', key: leader.key, prompt: '요약 붙이기', limit: 0,
    build: 'build', review: 'review', test: 'qa', routing: { parallel: 2, heavy: role, front: role, writer: role } })
  await vi.waitFor(() => expect(['done', 'failed']).toContain(team.status), { timeout: 8000 })
  expect(team).toMatchObject({ status: 'done', team: { outcome: 'pass' }, answer: '팀 결과 정리 완료' })
  expect(desk.jobs.filter(j => j.step).map(j => j.step?.stage)).toEqual(['plan', 'build', 'build', 'review', 'test', 'report'])
  expect(desk.jobs.find(j => j.step?.taskId === 2)?.usedModel).toBe('b/two')
  expect(new Set(desk.jobs.filter(j => j.step).map(j => j.sessionId)).size).toBe(5)
  expect(readFileSync(join(root, 'ui.txt'), 'utf8')).toBe('real ui change')
  expect(leader.teamId).toBeUndefined()
  expect(desk.active).toBe(0)
})

test('Codex가 제공하는 권한만 표시하고 확인 후 mode 설정을 보낸 뒤 재연결 시에도 첫 글보다 먼저 적용한다',async()=>{
  const traceDir = mkdtempSync(join(tmpdir(),'wwg-mode-'))
  dirs.push(traceDir)
  const file = join(traceDir,'calls.jsonl')
  const logs = () => readFileSync(file,'utf8').trim().split('\n').map(s=>JSON.parse(s))
  const confirm = vi.fn(async()=>true).mockResolvedValueOnce(false)
  const {manager,dir}=setup({id:'codex',args:[FAKE,file,'codex-modes']},confirm)
  const view=await manager.open(dir,null,'fake')
  await vi.waitFor(()=>expect(view.permissionMode).toBe('autoApprove'))
  expect(view.permissionChoices).toEqual(['readOnly','default','autoApprove','fullAccess'])
  await manager.setPermissionMode(view.key,'fullAccess')
  expect(view.permissionMode).toBe('autoApprove')
  expect(logs().some(c=>c.configId==='mode')).toBe(false)
  await manager.setPermissionMode(view.key,'fullAccess')
  expect(view.permissionMode).toBe('fullAccess')
  expect(logs().at(-1)).toMatchObject({method:'session/set_config_option',configId:'mode',value:'agent-full-access'})
  manager.agentChanged('fake',false,true)
  await manager.send(view.key,'사용량')
  await vi.waitFor(()=>expect(view.state).toBe('idle'))
  expect(logs().slice(-3).map(c=>c.method)).toEqual(['session/load','session/set_config_option','session/prompt'])
  expect(logs().at(-2).value).toBe('agent-full-access')
  for (const mode of ['default','readOnly','autoApprove'] as const) await manager.setPermissionMode(view.key,mode)
  expect(logs().slice(-3).map(c=>c.value)).toEqual(['workspace-write','read-only','agent'])
  await expect(manager.setPermissionMode(view.key,'allowAll')).rejects.toThrow()
  expect(confirm).toHaveBeenCalledTimes(2)
})

test('일반 ACP의 자동 승인과 모두 승인은 이번 한 번만 허용하고 수동으로 되돌리면 다시 묻는다',async()=>{
  const confirm = vi.fn(async()=>true)
  const {manager,dir}=setup({},confirm)
  const view=await manager.open(dir,null,'fake')
  await vi.waitFor(()=>expect(view.permissionChoices).toEqual(['default','autoApprove','allowAll']))
  await expect(manager.setPermissionMode(view.key,'fullAccess')).rejects.toThrow()
  for(const mode of ['autoApprove','allowAll'] as const) {
    await manager.setPermissionMode(view.key,mode)
    await manager.send(view.key,'수정')
    await vi.waitFor(()=>expect(view.state).toBe('idle'))
    const tool = lines(view).find(line => line.startsWith('Edit:'))
    expect(tool).toContain('고름: once')
    expect(tool).toContain(mode === 'allowAll' ? '모두 승인' : '자동 허용')
    expect(view.allowRules).toEqual([])
  }
  expect(confirm).toHaveBeenCalledOnce()
  await manager.setPermissionMode(view.key,'default')
  await manager.send(view.key,'연속 수정')
  await vi.waitFor(()=>expect(view.pending).toHaveLength(1))
  const pending = view.pending[0]
  await manager.setPermissionMode(view.key,'allowAll')
  expect(view.permissionMode).toBe('allowAll')
  expect(view.pending).toEqual([pending])
  manager.answer(view.key,view.pending[0].id,{kind:'deny'})
  await vi.waitFor(()=>expect(view.state).toBe('idle'))
  expect(lines(view).join('\n')).toContain('거절됨')
  expect(lines(view).join('\n')).toContain('두 번째 선택 once')
})

test('Codex 승인 요청과 대기 메시지가 있어도 다음 권한을 변경하고 다시 낮출 수 있다', async () => {
  const { manager, dir } = setup({ id: 'codex', args: [FAKE, '', 'codex-modes'] }, async () => true)
  const view = await manager.open(dir, null, 'fake')
  await manager.send(view.key, '수정')
  await vi.waitFor(() => expect(view.pending).toHaveLength(1))
  const pending = view.pending[0]
  await manager.send(view.key, '사용량')
  await manager.setPermissionMode(view.key, 'fullAccess')
  expect(view).toMatchObject({ permissionMode: 'fullAccess', turnPermissionMode: 'autoApprove', state: 'requires_action' })
  await manager.setPermissionMode(view.key, 'readOnly')
  expect(view).toMatchObject({ permissionMode: 'readOnly', turnPermissionMode: 'autoApprove' })
  expect(view.pending).toEqual([pending])
  expect(view.outbox?.items).toHaveLength(1)
  manager.answer(view.key, pending.id, { kind: 'deny' })
  await vi.waitFor(() => expect(view.state).toBe('idle'))
  expect(view.permissionMode).toBe('readOnly')
  expect(view.turnPermissionMode).toBeUndefined()
  expect(view.outbox).toBeUndefined()
  expect(lines(view)).toContain('user: 사용량')
})

test.each([true, false])('Codex 확인 도중 작업이 끝나면 사용자 선택(%s)이 끝난 뒤에 대기 메시지를 보낸다', async yes => {
  let confirm!: (ok: boolean) => void
  const { manager, dir } = setup({ id: 'codex', args: [FAKE, '', 'codex-modes'] },
    () => new Promise(resolve => { confirm = resolve }))
  const view = await manager.open(dir, null, 'fake')
  await manager.send(view.key, '수정')
  await vi.waitFor(() => expect(view.pending).toHaveLength(1))
  await manager.send(view.key, '사용량')
  const change = manager.setPermissionMode(view.key, 'fullAccess')
  manager.answer(view.key, view.pending[0].id, { kind: 'deny' })
  await vi.waitFor(() => expect(view.state).toBe('idle'))
  expect(view.changingMode).toBe(true)
  expect(lines(view)).not.toContain('user: 사용량')
  confirm(yes)
  await change
  await vi.waitFor(() => expect(view.state).toBe('idle'))
  expect(view.permissionMode).toBe(yes ? 'fullAccess' : 'autoApprove')
  expect(view.turnPermissionMode).toBeUndefined()
  expect(lines(view).filter(line => line === 'user: 사용량')).toHaveLength(1)
})

test('Codex가 모드 변경을 거부해도 현재 승인은 남기고 대기열을 일시 정지한다', async () => {
  const { manager, dir } = setup({ id: 'codex', args: [FAKE, '', 'codex-modes', 'reject-mode'] }, async () => true)
  const view = await manager.open(dir, null, 'fake')
  await manager.send(view.key, '수정')
  await vi.waitFor(() => expect(view.pending).toHaveLength(1))
  await manager.send(view.key, '사용량')
  await expect(manager.setPermissionMode(view.key, 'fullAccess')).rejects.toThrow('확인하지 않았습니다')
  expect(view.permissionMode).toBe('autoApprove')
  expect(view.state).toBe('requires_action')
  expect(view.outbox?.paused).toContain('권한')
  await expect(manager.followup(view.key, view.outbox!.items[0].id, 'resume')).rejects.toThrow('권한')
  await expect(manager.send(view.key, '다른 요청')).rejects.toThrow('권한')
  manager.answer(view.key, view.pending[0].id, { kind: 'deny' })
  await vi.waitFor(() => expect(view.state).toBe('idle'))
  expect(view.permissionMode).toBeNull()
  expect(lines(view)).toContain('Edit: 거절됨')
  expect(lines(view)).not.toContain('user: 사용량')
  await manager.setPermissionMode(view.key, 'default')
  await manager.followup(view.key, view.outbox!.items[0].id, 'resume')
  await vi.waitFor(() => expect(view.state).toBe('idle'))
  expect(view.outbox).toBeUndefined()
  expect(view.permissionMode).toBe('default')
  expect(lines(view)).toContain('user: 사용량')
})

test('DeepSeek를 하위 에이전트로 부르면 본문보다 먼저 추론·도구·출력을 표시하고 완료 시 보고값으로 바꾼다', async () => {
  const { dir, index, usage } = setup()
  const events: WwgEvent[] = []
  const deepseek = acpSdk({ id: 'deepseek', name: 'dsh', command: process.execPath, args: [FAKE, '', 'dsh-stream'] }, index)
  const dshMeter = vi.fn(async () => ({ total: { inputTokens: 24, outputTokens: 10, costUsd: null }, last: { inputTokens: 24, outputTokens: 10, costUsd: null } }))
  const manager = new SessionManager({
    sdk: {} as Sdk, env: {}, usage, agents: { deepseek }, dshMeter,
    emit: e => events.push(e), readGit: async () => NO_GIT,
  })
  managers.push(manager)
  const parent = await manager.open(dir, null)
  const child = await manager.openSubagent({ parent: parent.key, title: '계측', task: '테스트', agent: 'deepseek' })
  await vi.waitFor(() => expect(child.turnLive?.phase).toBe('done'))
  await vi.waitFor(() => expect(child.state).toBe('idle'))
  const before = events.slice(0, events.findIndex(e => e.type === 'delta'))
  const samples = before.flatMap(e => e.type === 'patch' && e.key === child.key && e.patch.turnLive ? [e.patch.turnLive] : [])
  expect(samples.map(sample => sample.phase)).toEqual(expect.arrayContaining(['reasoning', 'tool', 'answer']))
  expect(samples.some(s => s.rate && s.rate > 0)).toBe(true)
  expect(before.some(e => e.type === 'patch' && e.key === parent.key && e.patch.subagents?.[0]?.turnLive?.phase === 'reasoning')).toBe(true)
  expect(JSON.stringify(events)).not.toContain('private-')
  expect(child.turnUsage).toEqual({ inputTokens: 24, outputTokens: 10, totalTokens: 34, cachedTokens: 5, thoughtTokens: 6 })
  expect(child.turnUsageInterim).toBe(false)
  expect(child.turnLive).toMatchObject({ outputTokens: 10, estimated: false, average: 14.3 })
  expect(dshMeter).toHaveBeenCalledWith('fake-1', 8)
  expect(parent.subagents?.[0]?.turnUsage).toEqual(child.turnUsage)
  expect(parent.usage).toBeNull()
  expect(parent.turnUsage).toBeUndefined()
  expect(child.usage).toEqual({ inputTokens: 24, outputTokens: 10, costUsd: null })
  expect(child.contextTokens?.used).toBe(4000)
  await manager.send(child.key, '두 번째')
  expect(child.turnLive).toBeUndefined()
  expect(child.turnUsage).toBeNull()
  await vi.waitFor(() => expect(child.turnLive?.phase).toBe('done'))
  expect(child.turnUsage?.totalTokens).toBe(34)
})

test('단계별 토큰이 없어도 ACP가 확정한 출력량을 DeepSeek 속도 표시와 활동 요약에 함께 반영한다', async () => {
  const { dir, manager } = setup({ id:'deepseek', args:[FAKE,'','dsh-stream','acp-only'] })
  const parent = await manager.open(dir,null)
  const view = await manager.openSubagent({ parent:parent.key, title:'출력', task:'토큰', agent:'deepseek' })
  await vi.waitFor(() => expect(view.state).toBe('idle'))
  expect(view.turnUsage).toEqual({ inputTokens:24, outputTokens:10, totalTokens:34 })
  expect(view.turnUsageInterim).toBe(false)
  expect(view.turnLive).toMatchObject({ phase:'done', outputTokens:10, estimated:false })
  expect(parent.subagents?.[0]?.turnLive).toEqual(view.turnLive)
})

test.each([true, false])('DeepSeek 추정치는 해당 차례의 원본 기록으로만 확정한다 · 최신 기록 %s', async current => {
  const { dir, index, usage } = setup()
  const deepseek = acpSdk({ id:'deepseek', name:'dsh', command:process.execPath, args:[FAKE,'','dsh-stream','estimated'] }, index)
  const total = { inputTokens:24, outputTokens:10, costUsd:null }
  const exact = { inputTokens:24, outputTokens:10, totalTokens:34, cachedTokens:5, thoughtTokens:6 }
  const dshMeter = vi.fn(async () => ({ total, last:total, time:current ? Date.now() : 1, turnUsage:exact }))
  const manager = new SessionManager({
    sdk:{} as Sdk, env:{}, usage, agents:{ deepseek }, dshMeter, emit:vi.fn(), readGit:async () => NO_GIT,
  })
  managers.push(manager)
  const view = await manager.open(dir,null,'deepseek')
  await manager.send(view.key, '원본 확인')
  await vi.waitFor(() => expect(view.state).toBe('idle'))
  expect(dshMeter).toHaveBeenCalledWith('fake-1',8)
  if (current) {
    expect(view.turnUsage).toEqual(exact)
    expect(view.turnUsageInterim).toBe(false)
    expect(view.turnLive).toMatchObject({ phase:'done', outputTokens:10, estimated:false })
  } else {
    expect(view.turnUsage).toBeNull()
    expect(view.turnLive).toMatchObject({ phase:'done', estimated:true })
  }
})

test('Codex는 실제 응답 조각으로 속도를 계산하고 컨텍스트와 최종 사용량을 중복 반영하지 않는다', async () => {
  const { dir, manager, events, usage } = setup({ id: 'codex' })
  const view = await manager.open(dir, null, 'fake')
  await manager.send(view.key, '실시간')
  await vi.waitFor(() => expect(view.state).toBe('idle'))
  const frames = events.flatMap(e => e.type === 'patch' && e.patch.turnLive ? [e.patch.turnLive] : [])
  expect(frames.some(f => f.phase === 'answer' && f.rate && f.rate > 0)).toBe(true)
  expect(view.turnLive).toMatchObject({ source: 'codex', phase: 'done', average: expect.any(Number), estimated: false, outputTokens: 8 })
  expect(view.turnUsage).toMatchObject({ inputTokens: 20, outputTokens: 8, totalTokens: 28 })
  expect(usage.report(Date.now()).providers[0].today).toMatchObject({ inputTokens: 20, outputTokens: 8 })
  expect(view.contextTokens?.used).toBe(123456)
  await manager.send(view.key, '토큰만')
  await vi.waitFor(() => expect(view.state).toBe('idle'))
  expect(view.turnLive?.outputTokens).toBe(2)
  expect(view.turnLive?.rate).toBeUndefined()
  expect(view.turnLive?.averageScope === 'request' || view.turnLive?.average == null).toBe(true)
})

test('DeepSeek에만 큰 이미지 사본을 보내고 원본 미리보기, 여러 장의 순서와 다음 요청을 유지한다', async () => {
  const { dir, manager } = setup({ id: 'deepseek', args: [FAKE, '', 'images'] })
  const view = await manager.open(dir, null, 'deepseek')
  const png = await sharp({ create: { width: 1600, height: 1100, channels: 4, background: '#ff0000aa' } })
    .png({ compressionLevel: 0 }).toBuffer()
  expect(png.length).toBeGreaterThan(4 * 1024 * 1024)
  const large = { mediaType: 'image/png', data: png.toString('base64') }
  await manager.send(view.key, '이미지', [attachedPng, large])
  await vi.waitFor(() => expect(view.state).toBe('idle'))
  const wire = lines(view)[1]
  expect(wire).toMatch(/^assistant: 이미지 \| image\/png:\d+:iVBORw0KGg \| image\/webp:\d+:UklGR/)
  expect(Number(wire.match(/webp:(\d+)/)?.[1]) * 3 / 4).toBeLessThanOrEqual(DSH_INLINE_BYTES)
  const user = view.entries[0]
  if (user.kind !== 'user') throw new Error('전송된 메시지 없음')
  const preview = await manager.picture(view.key, user.previews![1])
  expect('data' in preview && preview.data === 'data:image/png;base64,' + large.data).toBe(true)
  await manager.send(view.key, '다음')
  await vi.waitFor(() => expect(lines(view).at(-1)).toBe('assistant: 다음'))
})

test('DeepSeek 사본 변환 실패 시 일부만 전송하지 않고 같은 세션을 다시 쓸 수 있다', async () => {
  const { dir, manager } = setup({ id: 'deepseek', args: [FAKE, '', 'images'] })
  const view = await manager.open(dir, null, 'deepseek')
  const invalid = Buffer.alloc(DSH_INLINE_BYTES + 5)
  Buffer.from(attachedPng.data, 'base64').copy(invalid, 0, 0, 12)
  await expect(manager.send(view.key, '보내지 말기', [attachedPng, { mediaType: 'image/png', data: invalid.toString('base64') }]))
    .rejects.toThrow('DeepSeek 전송용')
  expect(view.entries).toHaveLength(0)
  expect(view.state).toBe('idle')
  await manager.send(view.key, '복구')
  await vi.waitFor(() => expect(lines(view)).toEqual(['user: 복구', 'assistant: 복구']))
})

function lifecycle() {
  const dir = mkdtempSync(join(tmpdir(), 'wwg-link-'))
  dirs.push(dir)
  const file = join(dir, 'rpc')
  const { manager, events } = setup({ args: [FAKE, file, 'lifecycle'] })
  const calls = () => readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  return { manager, events, dir, calls }
}

test('일시적인 답변 오류가 연달아 발생해도 입력 순서대로 한 번씩만 전송한다', async () => {
  const { manager, dir, calls } = lifecycle()
  const v = await manager.open(dir, null, 'fake')
  const questions = ['일시적 오류', '일시적 오류', '세 번째', '네 번째']
  for (const question of questions) await manager.send(v.key, question)
  await vi.waitFor(() => expect(lines(v).at(-1)).toBe('assistant: a/one 네 번째'))
  expect(v.outbox).toBeUndefined()
  expect(v.entries.filter(e => e.kind === 'error')).toHaveLength(2)
  expect(calls().filter(c => c.method === 'session/prompt').map(c => c.prompt)).toEqual(questions)
})

test.each([true,false])('인증 실패 시 남은 글을 지키고 직접 보류한 상태도 유지한다 · 직접 보류 %s', async manual => {
  const { manager, dir, calls } = lifecycle()
  const v = await manager.open(dir, null, 'fake')
  await manager.send(v.key, '인증 오류')
  await manager.send(v.key, '나중에 보낼 글')
  const id = v.outbox!.items[0].id
  if (manual) await manager.followup(v.key, id, 'pause')
  await vi.waitFor(() => expect(v.state).toBe('idle'))
  expect(v.outbox?.paused).toContain(manual ? '잠시 멈췄습니다' : '로그인')
  expect(calls().filter(c => c.method === 'session/prompt')).toHaveLength(1)
  await manager.followup(v.key, id, 'resume')
  await vi.waitFor(() => expect(lines(v).at(-1)).toBe('assistant: a/one 나중에 보낼 글'))
  expect(v.outbox).toBeUndefined()
})

test('인증 서비스의 일시 장애는 다음 질문을 막지 않고 만료된 토큰은 한 번만 재개한다', async () => {
  const { manager, dir, calls } = lifecycle()
  const v = await manager.open(dir, null, 'fake')
  const questions = ['인증 서비스 오류', '인증 서비스 시간 초과', '만료 오류', '보관한 글']
  for (const text of questions) await manager.send(v.key, text)
  const sent = () => calls().filter(c => c.method === 'session/prompt').map(c => c.prompt)
  await vi.waitFor(() => expect(v.outbox?.paused).toContain('로그인'))
  expect(sent()).toEqual(questions.slice(0,3))
  expect(v.outbox?.items.map(item => item.preview)).toEqual(['보관한 글'])
  await manager.followup(v.key, v.outbox!.items[0].id, 'resume')
  await vi.waitFor(() => expect(lines(v).at(-1)).toBe('assistant: a/one 보관한 글'))
  expect(sent()).toEqual(questions)
  expect(v.outbox).toBeUndefined()
})

test.each(['상태 코드', '프록시 뒤'])('ACP가 보낸 HTTP 오류 코드를 대기열에도 적용해 503은 계속하고 401에서만 멈춘다 · %s', async phase => {
  const { manager, dir, calls } = lifecycle()
  const v = await manager.open(dir,null,'fake')
  const questions = [phase + ' 장애', phase + ' 만료', '다음 질문']
  for (const text of questions) await manager.send(v.key,text)
  const sent = () => calls().filter(c => c.method === 'session/prompt').map(c => c.prompt)
  await vi.waitFor(() => expect(v.outbox?.paused).toContain('로그인'))
  expect(sent()).toEqual(questions.slice(0,2))
  expect(v.outbox?.items.map(q => q.preview)).toEqual(['다음 질문'])
  await manager.followup(v.key,v.outbox!.items[0].id,'resume')
  await vi.waitFor(() => expect(lines(v).at(-1)).toBe('assistant: a/one 다음 질문'))
  expect(sent()).toEqual(questions)
  expect(v.outbox).toBeUndefined()
})

test('실행 중 종료 시 같은 세션과 모델을 복원하고 아직 보내지 않은 글만 자동 전송한다', async () => {
  const { manager, dir, calls } = lifecycle()
  const v = await manager.open(dir, null, 'fake')
  await manager.setModel(v.key, 'b/two')
  await manager.send(v.key, '실행 중 종료')
  await manager.send(v.key, '두 번째')
  await vi.waitFor(() => expect(v.health?.connection).toBe('recovering'))
  expect(v.outbox?.paused).toBeUndefined()
  await manager.send(v.key, '복원 중 추가')
  await vi.waitFor(() => expect(lines(v).at(-1)).toBe('assistant: b/two 복원 중 추가'), { timeout:4000 })
  expect(v.health?.connection).toBe('connected')
  expect(v.state).toBe('idle')
  expect(v.model).toBe('b/two')
  expect(v.outbox).toBeUndefined()
  expect(v.entries.filter(e => e.kind === 'error')).toHaveLength(1)
  expect(calls().filter(c => c.method === 'session/prompt').map(c => c.prompt)).toEqual(['실행 중 종료','두 번째','복원 중 추가'])
  expect(calls().filter(c => c.method === 'session/load')).toMatchObject([{ sessionId: 'fake-1' }])
  expect(v.usage?.outputTokens).toBe(6)
})

test('상태 조회 시간과 연결 시간 초과로 종료된 프로세스는 이미 넘긴 글을 반복하지 않고 후속 질문만 복원한다', async () => {
  const { manager, dir, calls } = lifecycle()
  const v = await manager.open(dir, null, 'fake')
  const questions = ['상태 조회 지연','응답 시간 초과 뒤 종료','남은 질문']
  for (const text of questions) await manager.send(v.key,text)
  await vi.waitFor(() => expect(lines(v).at(-1)).toBe('assistant: a/one 남은 질문'), { timeout:4000 })
  expect(calls().filter(c => c.method === 'session/prompt').map(c => c.prompt)).toEqual(questions)
  expect(calls().filter(c => c.method === 'session/load')).toMatchObject([{ sessionId:'fake-1' }])
  expect(v.entries.filter(e => e.kind === 'error')).toHaveLength(2)
  expect(v.outbox).toBeUndefined()
})

test('연속 종료 시 복원을 한 번만 시도하고 남은 글은 수동 재개할 때까지 보존한다', async () => {
  const { manager, dir, calls } = lifecycle()
  const v = await manager.open(dir, null, 'fake')
  for (const text of ['실행 중 종료','실행 중 종료','남은 글']) await manager.send(v.key, text)
  await vi.waitFor(() => expect(v.health?.connection).toBe('lost'), { timeout:4000 })
  expect(v.outbox?.items.map(i => i.preview)).toEqual(['남은 글'])
  expect(v.outbox?.paused).toBeTruthy()
  expect(calls().filter(c => c.method === 'session/load')).toHaveLength(1)
  await manager.reconnect(v.key)
  expect(calls().filter(c => c.method === 'session/prompt')).toHaveLength(2)
  await manager.followup(v.key, v.outbox!.items[0].id, 'resume')
  await vi.waitFor(() => expect(lines(v).at(-1)).toBe('assistant: a/one 남은 글'))
  expect(calls().filter(c => c.method === 'session/prompt')).toHaveLength(3)
})

test('응답이 끝난 뒤에만 끊어진 유휴 연결을 한 번 복원하고 프롬프트를 반복하지 않는다', async () => {
  const { manager, dir, calls, events } = lifecycle()
  const v = await manager.open(dir, null, 'fake')
  await manager.send(v.key, '유휴 종료')
  await vi.waitFor(() => expect(v.health?.connection).toBe('recovering'))
  await vi.waitFor(() => expect(v.health?.connection).toBe('connected'), { timeout: 4000 })
  expect(calls().filter(c => c.method === 'session/load')).toHaveLength(1)
  expect(calls().filter(c => c.method === 'session/prompt')).toHaveLength(1)
  expect(lines(v)).toEqual(['user: 유휴 종료', 'assistant: a/one 유휴 종료'])
  expect(events.some(e => e.type === 'patch' && e.patch.health?.firstOutputAt)).toBe(true)
  expect(v.health?.finishedAt).toBeGreaterThanOrEqual(v.health!.firstOutputAt!)
  await manager.send(v.key, '계속')
  await vi.waitFor(() => expect(lines(v).at(-1)).toBe('assistant: a/one 계속'))
  expect(v.usage?.outputTokens).toBe(6)
})

test('중단 명령을 무시한 ACP는 제한 시간 뒤 닫고 부분 응답과 대기열을 보존한다', async () => {
  const { manager, dir, calls } = lifecycle()
  const view = await manager.open(dir, null, 'fake')
  await manager.send(view.key, '중단 무시')
  await manager.send(view.key, '다음 요청')
  await vi.waitFor(() => expect(view.streamingText).toBe('부분 응답'))
  await expect(manager.reconnect(view.key)).rejects.toThrow('실행 중')
  vi.useFakeTimers()
  try {
    await manager.interrupt(view.key)
    expect(view.health?.connection).toBe('stopping')
    await vi.advanceTimersByTimeAsync(8100)
    expect(view.state).toBe('error')
    expect(view.health).toMatchObject({ connection: 'lost', cause: 'timeout' })
    expect(lines(view)).toContain('assistant: 부분 응답')
    expect(view.streamingText).toBe('')
    expect(view.outbox?.paused).toBeTruthy()
  } finally { vi.useRealTimers() }
  await manager.reconnect(view.key)
  expect(calls().filter(c => c.method === 'session/prompt')).toHaveLength(1)
  expect(view.outbox?.items[0].preview).toBe('다음 요청')
})

test('초기화 직후 중단한 요청은 CLI 준비가 끝나도 뒤늦게 전송하지 않는다', async () => {
  const { manager, dir, calls } = lifecycle()
  const view = await manager.open(dir, null, 'fake')
  await manager.send(view.key, '보내지 말기')
  await manager.interrupt(view.key)
  await vi.waitFor(() => expect(view.state).toBe('idle'))
  expect(calls().filter(c => c.method === 'session/prompt')).toHaveLength(0)
  await manager.send(view.key, '실제 요청')
  await vi.waitFor(() => expect(view.state).toBe('idle'))
  expect(calls().filter(c => c.method === 'session/prompt')).toHaveLength(1)
  expect(lines(view)).toContain('assistant: a/one 실제 요청')
})

test('재개를 지원하지 않는 연결은 재연결 요청으로 닫지 않는다', async () => {
  const { manager, dir } = setup({ args: [FAKE, '', 'unsupported'] })
  const view = await manager.open(dir, null, 'fake')
  await manager.models(view.key)
  await expect(manager.reconnect(view.key)).rejects.toThrow('현재 연결을 유지')
  await manager.send(view.key, '사용량')
  await vi.waitFor(() => expect(view.turnUsage?.outputTokens).toBe(5))
})

test('초기화 중 이미지와 글을 연달아 보내도 글이 먼저 전달되지 않는다', async () => {
  const { manager, dir } = setup({ args: [FAKE, '', 'files'] })
  const view = await manager.open(dir, null, 'fake')
  const image = manager.send(view.key, '첫 이미지', [attachedPng])
  await manager.send(view.key, '뒤의 글')
  expect(view.outbox?.items[0].preview).toBe('뒤의 글')
  await image
  await vi.waitFor(() => expect(lines(view)).toHaveLength(4))
  expect(lines(view)[0]).toBe('user: 첫 이미지')
  expect(lines(view)[1]).toContain('첨부 이미지 파일 ')
  expect(lines(view).slice(2)).toEqual(['user: 뒤의 글', 'assistant: 뒤의 글'])
  expect(view.state).toBe('idle')
  expect(view.outbox).toBeUndefined()
})

test('이미지 전송 준비 중 중단하면 첨부와 대기 메시지 모두 뒤늦게 내보내지 않는다', async () => {
  const { manager, dir } = setup({ args: [FAKE, '', 'images'] })
  const view = await manager.open(dir, null, 'fake')
  const sending = manager.send(view.key, '전송 금지', [attachedPng])
  await manager.send(view.key, '보류할 글')
  await manager.interrupt(view.key)
  await expect(sending).rejects.toThrow('이미지 전송을 중단')
  expect(view.state).toBe('idle')
  expect(view.entries).toHaveLength(0)
  expect(view.outbox?.paused).toBeTruthy()
  await manager.followup(view.key, view.outbox!.items[0].id, 'resume')
  await vi.waitFor(() => expect(lines(view)).toEqual(['user: 보류할 글', 'assistant: 보류할 글']))
})

test('첫 첨부 준비 실패는 뒤에 입력한 별도 질문을 보류하지 않는다', async () => {
  const { manager, dir } = setup({ args: [FAKE, '', 'files'] })
  const view = await manager.open(dir, null, 'fake')
  const sending = manager.send(view.key, '잘못된 첨부', [{ ...attachedPng, data: 'aGk=' }])
  await manager.send(view.key, '뒤의 질문')
  await expect(sending).rejects.toThrow('이미지 파일 형식')
  await vi.waitFor(() => expect(lines(view)).toEqual(['user: 뒤의 질문', 'assistant: 뒤의 질문']))
  expect(view.outbox).toBeUndefined()
})

test.each([false,true])('대기 첨부 준비 실패는 그 글만 남기고 이후 질문을 모두 전송한다 · DeepSeek %s', async deepseek => {
  const id = deepseek ? 'deepseek' : 'fake'
  const { manager, dir } = setup({ id, args:[FAKE, '', deepseek ? 'images' : 'files'] })
  const v = await manager.open(dir, null, id)
  await manager.send(v.key, '시작')
  await manager.send(v.key, '잘못된 첨부', [{ ...attachedPng, data:'aGk=' }])
  await manager.send(v.key, '뒤의 질문')
  await vi.waitFor(() => expect(lines(v).at(-1)).toBe('assistant: 뒤의 질문'))
  expect(v.outbox?.paused).toBeUndefined()
  expect(v.outbox?.items).toMatchObject([{ preview:'잘못된 첨부', issue:expect.stringContaining('이미지 파일 형식') }])
  const failed = v.outbox!.items[0].id
  await manager.followup(v.key, failed, 'resend')
  await vi.waitFor(() => expect(v.outbox?.items[0].issue).toContain('이미지 파일 형식'))
  await manager.send(v.key, '새 질문')
  await vi.waitFor(() => expect(lines(v).at(-1)).toBe('assistant: 새 질문'))
  expect(v.entries.filter(e => e.kind === 'user').map(e => e.text)).toEqual(['시작','뒤의 질문','새 질문'])
  await manager.followup(v.key, failed, 'remove')
  expect(v.outbox).toBeUndefined()
})

test('유휴 복원 직후 다시 죽은 어댑터는 자동으로 계속 띄우지 않는다', async () => {
  const { manager, dir } = setup({ args: [FAKE, '', 'repeat-crash'] })
  const view = await manager.open(dir, null, 'fake')
  await manager.send(view.key, '유휴 종료')
  await vi.waitFor(() => expect(view.health?.connection).toBe('recovering'))
  await vi.waitFor(() => expect(view.health?.connection).toBe('lost'), { timeout: 4000 })
  expect(view.state).toBe('error')
  expect(lines(view).filter(x => x.startsWith('user:'))).toHaveLength(1)
})

test('사고 과정의 신호만 진단에 남기고 답변을 시작한 것으로 세지 않는다', async () => {
  const { manager, dir, events } = lifecycle()
  const view = await manager.open(dir, null, 'fake')
  await manager.send(view.key, '생각 중')
  await vi.waitFor(() => expect(view.health?.phase).toBe('reasoning'))
  expect(view.health?.firstOutputAt).toBeUndefined()
  expect(view.streamingText).toBe('')
  expect(JSON.stringify(events)).not.toContain('진단에 담지 않을 텍스트')
})

test('연결을 닫을 때 입력 종료와 SIGTERM을 모두 무시하는 CLI도 정리한다', async () => {
  const children = () => process.getActiveResourcesInfo().filter(x => x === 'ProcessWrap').length
  await vi.waitFor(() => expect(children()).toBe(0))
  const { manager, dir } = setup({ args: [FAKE, '', 'ignore-stop'] })
  const view = await manager.open(dir, null, 'fake')
  await manager.models(view.key)
  expect(children()).toBe(1)
  await manager.closeAll()
  await vi.waitFor(() => expect(children()).toBe(0), { timeout: 3600 })
})

test('일반 ACP의 답변 속도도 보이는 창과 무관하게 측정하고 실제 사용량을 한 번만 집계한다', async () => {
  const { dir, manager, events } = setup()
  const view = await manager.open(dir, null, 'fake')
  await manager.send(view.key, '실시간')
  await vi.waitFor(() => expect(view.state).toBe('idle'))
  const frames = events.flatMap(e => e.type === 'patch' && e.patch.turnLive ? [e.patch.turnLive] : [])
  expect(frames.some(f => f.phase === 'answer' && f.rate && f.rate > 0)).toBe(true)
  expect(view.turnLive).toMatchObject({ source: 'cli', phase: 'done', average: expect.any(Number), estimated: false, outputTokens: 8 })
  expect(view.health?.peakRate).toBeGreaterThan(0)
  expect(view.turnUsage).toMatchObject({ inputTokens: 20, outputTokens: 8, totalTokens: 28 })
  expect(view.usage?.outputTokens).toBe(8)
})

test('DeepSeek에서 이미지 헤더만 정상인 작은 PNG를 보내기 전에 거절하고 다음 사진은 같은 세션으로 보낸다', async () => {
  const { dir, manager } = setup({ id:'deepseek', args:[FAKE,'','images'] })
  const view = await manager.open(dir,null,'deepseek')
  const damaged = { mediaType:'image/png', data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=' }
  await expect(manager.send(view.key, '손상된 그림', [attachedPng,damaged])).rejects.toThrow('DeepSeek에서 이미지를 읽을 수 없습니다.')
  expect(view.entries).toHaveLength(0)
  const sessionId = view.sessionId
  await manager.send(view.key, '정상 그림', [attachedPng])
  await vi.waitFor(() => expect(lines(view).at(-1)).toContain('image/png:'))
  expect(view.sessionId).toBe(sessionId)
})

test.each(['old','refuse','permission','worker'])('내장 배정 서버 수명과 등록 실패 처리 · %s',async mode => {
  const dir = mkdtempSync(join(tmpdir(),'wwg-team-acp-'))
  dirs.push(dir)
  const log = join(dir,'calls')
  const sdk = acpSdk({ id:'codex',name:'Codex',command:process.execPath,args:[FAKE,log,'supportsHttp',mode] },
    createSessionIndex(join(dir,'sessions.json')))
  const queue = createQueue<never>()
  const manual = vi.fn(async () => ({ behavior:'deny' as const,message:'거절' }))
  const run = sdk.query({
    prompt:queue.iterable, options:{ cwd:dir,env:{ PATH:process.env.PATH },canUseTool:manual },delegated:mode === 'worker',
    teamBridge:{ propose:vi.fn(),accepts:input => (input as {wwg_ticket?:string})?.wwg_ticket === 'valid' },
  })
  queue.push({ type:'user',message:{role:'user',content:'일반 질문'} } as never)
  queue.end()
  const messages = []
  let failure = ''
  try {
    for await (const msg of run) messages.push(msg)
  } catch (error) {
    failure = String(error)
  } finally {
    run.close()
  }
  const calls = readFileSync(log,'utf8').trim().split('\n').map(s => JSON.parse(s))
  const opens = calls.filter(c => c.method === 'session/new')
  expect(opens).toHaveLength(mode === 'old' ? 2 : 1)
  expect(opens[0].mcpServers).toHaveLength(mode === 'worker' ? 0 : 1)
  expect(calls.filter(c => c.method === 'session/prompt')).toHaveLength(mode === 'refuse' ? 0 : 1)
  if (mode === 'old') expect(opens[1].mcpServers).toEqual([])
  if (mode === 'refuse') {
    expect(failure).toContain('permission denied')
    expect(failure).not.toMatch(/\/mcp\/[0-9a-f]{64}/)
  } else {
    expect(failure).toBe('')
    if (mode === 'permission') {
      expect(manual).toHaveBeenCalledTimes(2)
      expect(JSON.stringify(messages)).toContain('yes,no,no,no,no,취소')
    } else expect(JSON.stringify(messages)).toContain('받은 글 일반 질문')
  }
  if (mode !== 'worker') await expect(fetch(opens[0].mcpServers[0].url)).rejects.toThrow()
})

test.each(['foreign','partial','login','service'])('기존 ACP 세션의 HTTP MCP 등록을 다시 시도할 수 있는 오류만 구분한다 · %s', async mode => {
  const dir = mkdtempSync(join(tmpdir(),'wwg-resume-'))
  dirs.push(dir)
  const log = join(dir,'calls')
  const sdk = acpSdk({ id:'fake', name:'Fake', command:process.execPath, args:[FAKE,log,'supportsHttp',mode] },
    createSessionIndex(join(dir,'sessions.json')))
  const queue = createQueue<never>()
  const run = sdk.query({ prompt:queue.iterable, options:{ cwd:dir, env:{ PATH:process.env.PATH }, resume:'fake-1' },
    teamBridge:{ propose:vi.fn(), accepts:() => false } })
  queue.push({ type:'user', message:{ role:'user', content:'한 번만' } } as never)
  queue.end()
  const messages = []
  let error = ''
  try {
    for await (const msg of run) messages.push(msg)
  } catch (err) { error = String(err) }
  finally { run.close() }
  const calls = readFileSync(log,'utf8').trim().split('\n').map(s => JSON.parse(s))
  const opens = calls.filter(c => c.method === 'session/load')
  const sent = calls.filter(c => c.method === 'session/prompt')
  expect(opens[0].mcpServers).toHaveLength(1)
  expect(opens).toHaveLength(mode === 'foreign' ? 2 : 1)
  expect(sent).toHaveLength(mode === 'foreign' ? 1 : 0)
  if (mode === 'foreign') {
    expect(error).toBe('')
    expect(opens[1].mcpServers).toEqual([])
    expect(JSON.stringify(messages)).not.toContain('unrelated-secret')
  } else expect(error).toContain('MCP not supported')
  await expect(fetch(opens[0].mcpServers[0].url)).rejects.toThrow()
})
