import { expect, test, vi } from 'vitest'
import type { Entry, GitInfo, WwgEvent } from '../shared/types'
import { CANCEL_MESSAGE } from './permissions'
import { DEFAULT_TEAM } from '../shared/team-settings'
import { isRecentExternal, NEW_SESSION_TITLE, NO_CHECKPOINT, NOT_LOGGED_IN_HINT, NOT_SAVED_YET, PROVIDER_HINT, REWIND_BUSY, SessionManager, type Sdk } from './sessions'

const DIR = '/tmp/wwg-프로젝트'
const NOW = 1_800_000_000_000
const NO_GIT: GitInfo = { isRepo: false, branch: null, changes: [] }
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
const messageBody = (content: unknown) => Array.isArray(content) ? content.map(b => b.text).join('\n') : String(content)

type Item = { msg?: unknown; error?: Error; done?: true }

// 받은 인자를 기록하고, 테스트가 밀어 넣는 메시지를 내보내는 가짜 query
function fakeQuery(params: { prompt: AsyncIterable<{ message: { content: unknown } }>; options: Record<string, any> }, context: Record<string, unknown> = { percentage: 12 }) {
  const items: Item[] = []
  let wake: (() => void) | null = null
  const put = (item: Item) => { items.push(item); wake?.() }
  return {
    params,
    emit: (msg: unknown) => put({ msg }),
    fail: (error: Error) => put({ error }),
    interrupt: vi.fn(async () => undefined),
    setModel: vi.fn(async () => {}),
    applyFlagSettings: vi.fn(async () => {}),
    setPermissionMode: vi.fn(async (): Promise<{ mode: string } | undefined> => undefined),
    supportedModels: vi.fn(async () => [{ value: 'claude-opus-5-5', displayName: 'Opus 5.5', description: '', supportsAutoMode: true }]),
    getContextUsage: vi.fn(async () => context),
    rewindFiles: vi.fn(async (_id: string, _options?: { dryRun?: boolean }): Promise<Record<string, unknown>> => ({ canRewind: true, filesChanged: ['a.ts', 'b.ts'], insertions: 3, deletions: 1 })),
    close: vi.fn(() => put({ done: true })),
    async *[Symbol.asyncIterator]() {
      for (;;) {
        const item = items.shift()
        if (!item) await new Promise<void>((resolve) => (wake = resolve))
        else if (item.error) throw item.error
        else if (item.done) return
        else yield item.msg
      }
    },
  }
}

type SubagentHooks = NonNullable<ConstructorParameters<typeof SessionManager>[0]['subagents']>

function setup(over: { turns?: { available(): Promise<boolean> }; subagents?: SubagentHooks; teamMembers?: ConstructorParameters<typeof SessionManager>[0]['teamMembers']; delegate?: ConstructorParameters<typeof SessionManager>[0]['delegate']; confirmAccess?: (message:string, button:string) => Promise<boolean>; agents?: Record<string, unknown>; sessions?: unknown[]; messages?: unknown[]; providers?: unknown; library?: (agent: string) => Record<string, unknown>; usage?: unknown; compact?: unknown; context?: Record<string, unknown> } = {}) {
  const clock = { now: NOW }
  const runs: ReturnType<typeof fakeQuery>[] = []
  const sdk = {
    query: vi.fn((params: Parameters<typeof fakeQuery>[0]) => { const q = fakeQuery(params, over.context); runs.push(q); return q }),
    listSessions: vi.fn(async () => over.sessions ?? []),
    getSessionMessages: vi.fn(async (_id: string, _options?: unknown): Promise<unknown[]> => over.messages ?? []),
    forkSession: vi.fn(async (_id: string, _options?: unknown) => ({ sessionId: 'f1' })),
  }
  const events: WwgEvent[] = []
  const manager = new SessionManager({
    turns: over.turns as never,
    subagents: over.subagents,
    confirmAccess: over.confirmAccess,
    delegate: over.delegate,
    teamMembers: over.teamMembers,
    sdk: sdk as unknown as Sdk,
    env: { PATH: '/opt/homebrew/bin:/usr/bin' },
    emit: (e) => events.push(e),
    readGit: vi.fn(async () => NO_GIT),
    now: () => clock.now,
    ...(over.compact ? { compact: () => over.compact as never } : {}),
    ...(over.agents ? { agents: over.agents as never } : {}),
    ...(over.providers ? { providers: over.providers as never } : {}),
    ...(over.library ? { library: over.library } : {}),
    ...(over.usage ? { usage: over.usage as never } : {}),
  })
  const patches = (key: string) => events.flatMap((e) => (e.type === 'patch' && e.key === key ? [e.patch] : []))
  const added = (key: string): Entry[] => events.flatMap((e) => (e.type === 'ops' && e.key === key ? e.ops.flatMap((o) => (o.op === 'add' ? [o.entry] : [])) : []))
  return { sdk, runs, events, manager, patches, added, clock }
}

const init = { type: 'system', subtype: 'init', session_id: 's1', model: 'claude-opus-5-5', permissionMode: 'default' }
const assistant = (uuid: string, content: unknown[]) => ({ type: 'assistant', uuid, parent_tool_use_id: null, message: { role: 'assistant', content } })
const history = [
  { type: 'user', uuid: 'u1', session_id: 's1', parent_tool_use_id: null, message: { role: 'user', content: '로그인 화면을 만들어줘' } },
  { type: 'assistant', uuid: 'a1', session_id: 's1', parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: '만들었습니다' }] } },
]

test('새 세션의 첫 전송이 정해진 옵션으로 query를 시작한다', async () => {
  const { manager, runs } = setup()
  const view = await manager.open(DIR, null)
  expect(view.key).toMatch(/^new:/)
  expect(view.title).toBe(NEW_SESSION_TITLE)
  await manager.send(view.key, '안녕')
  const { options, prompt } = runs[0].params
  expect(options.cwd).toBe(DIR)
  expect(options.resume).toBeUndefined()
  expect(options.env).toMatchObject({ PATH: '/opt/homebrew/bin:/usr/bin', CLAUDE_CODE_ENABLE_TODO_TOOLS: '1', CLAUDE_CODE_ENABLE_TASKS: '0', CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1' })
  expect(options.systemPrompt).toEqual({ type: 'preset', preset: 'claude_code' })
  expect(options).not.toHaveProperty('permissionMode')
  expect(options).not.toHaveProperty('settingSources')
  const first = await prompt[Symbol.asyncIterator]().next()
  expect(first.value.message.content).toBe('안녕')
  expect(view.title).toBe('안녕')
  expect(view.state).toBe('running')
})

test('init 메시지가 sessionId, 모델, 모드를 알린다', async () => {
  const { manager, runs, events } = setup()
  const { key } = await manager.open(DIR, null)
  await manager.send(key, '안녕')
  runs[0].emit(init)
  await flush()
  expect(events).toContainEqual({ type: 'patch', key, patch: { sessionId: 's1', model: 'claude-opus-5-5', permissionMode: 'default' } })
})

test('어시스턴트 메시지가 대화 항목과 요약으로 나온다', async () => {
  const { manager, runs, patches, added } = setup()
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '할 일을 세워줘')
  runs[0].emit({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '세우' } } })
  await flush()
  expect(view.streamingText).toBe('세우')
  const todos = [{ content: 'A', status: 'completed', activeForm: 'A 중' }, { content: 'B', status: 'pending', activeForm: 'B 중' }]
  runs[0].emit({ ...assistant('a1', [{ type: 'text', text: '세웠습니다' }, { type: 'tool_use', id: 't1', name: 'TodoWrite', input: { todos } }]), context_usage: { percentage: 41 } })
  await flush()
  expect(added(view.key).map((e) => e.id)).toEqual([expect.stringMatching(UUID), 'a1:0', 't1'])
  expect(patches(view.key).some((p) => p.summary?.todoTotal === 2 && p.streamingText === '' && p.contextPercent === 41)).toBe(true)
  expect(view.summary.todoDone).toBe(1)
})

test('권한 요청이 대기 목록과 상태로 나오고 답하면 풀린다', async () => {
  const { manager, runs, patches } = setup()
  const view = await manager.open(DIR, null)
  await manager.send(view.key, 'ls 해줘')
  const result = runs[0].params.options.canUseTool('Bash', { command: 'ls' }, { signal: new AbortController().signal, toolUseID: 'r1' })
  expect(patches(view.key).some((p) => p.pending?.length === 1 && p.state === 'requires_action')).toBe(true)
  manager.answer(view.key, 'r1', { kind: 'allow' })
  expect(await result).toEqual({ behavior: 'allow', updatedInput: { command: 'ls' } })
  expect(view.pending).toEqual([])
  expect(view.state).toBe('running')
})

test('지난 세션을 열면 기록에서 대화와 요약을 복원한다', async () => {
  const { manager } = setup({ messages: history })
  const view = await manager.open(DIR, 's1')
  expect(view.entries).toHaveLength(2)
  expect(view.summary.goal).toBe('로그인 화면을 만들어줘')
  expect(view.state).toBe('idle')
  expect(view.contextPercent).toBeNull()
  expect(view.tasks).toEqual([])
  expect(view.git).toEqual(NO_GIT)
})

test('같은 세션을 두 번 열면 같은 화면 상태를 돌려준다', async () => {
  const { manager, sdk } = setup({ messages: history })
  const [a, b] = await Promise.all([manager.open(DIR, 's1'), manager.open(DIR, 's1')])
  const c = await manager.open(DIR, 's1')
  expect(b.key).toBe(a.key)
  expect(c.key).toBe(a.key)
  expect(sdk.getSessionMessages).toHaveBeenCalledTimes(1)
  expect(sdk.getSessionMessages).toHaveBeenCalledWith('s1', { dir: DIR })
})

test('목록, 불러오는 중, 열어 둔 상태 모두 다른 작업공간에서 같은 ID로 대화를 열지 않는다', async () => {
  const { manager, sdk } = setup({ sessions:[{ sessionId:'s1',summary:'보관할 대화',lastModified:NOW }] })
  await manager.list(DIR)
  await expect(manager.open('/other','s1')).rejects.toThrow('작업공간')
  expect(sdk.getSessionMessages).not.toHaveBeenCalled()
  const loading = manager.open(DIR,'s1')
  await expect(manager.open('/other','s1')).rejects.toThrow('작업공간')
  const view = await loading
  await expect(manager.open('/other','s1')).rejects.toThrow('작업공간')
  expect(await manager.open(DIR,'s1')).toBe(view)
  expect(sdk.getSessionMessages).toHaveBeenCalledOnce()
})

test.each(['new','history','child'])('닫기 전에 요청한 비동기 열기는 폴더를 늦게 읽어도 실행기를 다시 만들지 않는다 · %s', async kind => {
  const { sdk } = setup()
  const other = setup({ sessions:[{ sessionId:'s1', summary:'test', lastModified:NOW }] }).sdk
  let release!: () => void
  const reading = new Promise<GitInfo>(resolve => { release = () => resolve(NO_GIT) })
  const readGit = vi.fn(async () => NO_GIT)
  const m = new SessionManager({ sdk:sdk as unknown as Sdk, agents:{ fake:other as unknown as Sdk }, env:{}, emit:vi.fn(), readGit })
  const parent = await m.open(DIR,null)
  await m.list(DIR)
  readGit.mockReturnValueOnce(reading)
  const pending = kind === 'child' ? m.openSubagent({ parent:parent.key, agent:'fake', task:'할 일', title:'제목' })
    : m.open(DIR,kind === 'new' ? null : 's1','fake')
  const result = pending.then(() => 'opened', e => e.message)
  await m.closeAll()
  release()
  await flush()
  expect(other.query).not.toHaveBeenCalled()
  expect(await result).toContain('취소')
  expect(m.activeCount()).toBe(0)
  const next = await m.open(DIR,null,'fake')
  expect(next.agent).toBe('fake')
  await m.closeAll()
})

test('이미 완료된 폴더 조회를 인계하는 사이에 종료해도 새 프로세스를 만들지 않는다', async () => {
  const { sdk } = setup()
  const m = new SessionManager({ sdk:sdk as unknown as Sdk, agents:{ fake:sdk as unknown as Sdk },
    env:{}, emit:vi.fn(), readGit:() => Promise.resolve(NO_GIT) })
  const result = m.open(DIR,null,'fake').then(() => '열림', err => err.message)
  await Promise.resolve()
  await m.closeAll()
  const message = await result
  if (sdk.query.mock.calls.length) expect(sdk.query.mock.results[0].value.close).toHaveBeenCalled()
  else expect(message).toContain('취소')
})

test('지난 세션에서 보내면 resume으로 시작한다', async () => {
  const { manager, runs } = setup({ messages: history })
  const { key } = await manager.open(DIR, 's1')
  await manager.send(key, '이어서 해줘')
  expect(runs[0].params.options.resume).toBe('s1')
})

test('로그인 오류는 안내와 함께 오류 상태가 되고 다음 전송에서 다시 시작한다', async () => {
  const { manager, runs, sdk, added } = setup()
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '안녕')
  const waiting = runs[0].params.options.canUseTool('Bash', {}, { signal: new AbortController().signal, toolUseID: 'r1' })
  runs[0].emit(init)
  runs[0].fail(new Error('Not logged in · Please run /login'))
  await flush()
  const error = added(view.key).find((e) => e.kind === 'error')
  expect(error?.kind === 'error' && error.text).toBe(`Not logged in · Please run /login\n${NOT_LOGGED_IN_HINT}`)
  expect(view.state).toBe('error')
  expect(await waiting).toEqual({ behavior: 'deny', message: CANCEL_MESSAGE })
  await manager.send(view.key, '다시')
  expect(sdk.query).toHaveBeenCalledTimes(2)
  expect(runs[1].params.options.resume).toBe('s1')
  expect(view.state).toBe('running')
})

test('최근에 바뀐 외부 세션만 확인이 필요하다', async () => {
  expect(isRecentExternal(1000, 1000 + 119_999)).toBe(true)
  expect(isRecentExternal(1000, 1000 + 120_000)).toBe(false)
  const { manager, sdk } = setup({ sessions: [{ sessionId: 's1', summary: '로그인 화면', lastModified: NOW - 60_000 }, { sessionId: 's2', summary: '', firstPrompt: '', lastModified: NOW - 600_000 }] })
  expect(await manager.list(DIR)).toEqual([
    { sessionId: 's1', dir: DIR, title: '로그인 화면', lastModified: NOW - 60_000, agent: 'claude' },
    { sessionId: 's2', dir: DIR, title: '(제목 없음)', lastModified: NOW - 600_000, agent: 'claude' },
  ])
  // 워크트리의 세션은 이 폴더에서 이어 할 수 없어서 목록에 넣지 않는다
  expect(sdk.listSessions).toHaveBeenCalledWith({ dir: DIR, limit: 200, includeWorktrees: false })
  const recent = await manager.open(DIR, 's1')
  expect(recent.title).toBe('로그인 화면')
  expect(manager.needsConfirm(recent.key)).toBe(true)
  await manager.send(recent.key, '이어서')
  expect(manager.needsConfirm(recent.key)).toBe(false)
  expect(manager.needsConfirm((await manager.open(DIR, 's2')).key)).toBe(false)
  expect(manager.needsConfirm((await manager.open(DIR, null)).key)).toBe(false)
})

test('closeAll이 대기 요청을 풀고 실행을 닫는다', async () => {
  const { manager, runs } = setup()
  const { key } = await manager.open(DIR, null)
  await manager.send(key, '안녕')
  expect(manager.activeCount()).toBe(1)
  const waiting = runs[0].params.options.canUseTool('Bash', {}, { signal: new AbortController().signal, toolUseID: 'r1' })
  await manager.closeAll()
  expect(await waiting).toEqual({ behavior: 'deny', message: CANCEL_MESSAGE })
  expect(runs[0].close).toHaveBeenCalled()
  expect(manager.activeCount()).toBe(0)
})

test('종료한 CLI가 보낸 늦은 권한 요청은 같은 번호의 다음 세션에 영향을 주지 않는다', async () => {
  const { manager, runs } = setup()
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '처음')
  const ask = (i: number) => runs[i].params.options.canUseTool('Read', { i }, { signal:new AbortController().signal, toolUseID:'same' })
  await manager.closeAll()
  const late = ask(0)
  expect(view.pending).toEqual([])
  await expect(late).resolves.toEqual({ behavior:'deny', message:CANCEL_MESSAGE })
  await manager.send(view.key, '다음')
  const current = ask(1)
  await expect(ask(0)).resolves.toEqual({ behavior:'deny', message:CANCEL_MESSAGE })
  expect(view.pending).toMatchObject([{ id:'same', input:{ i:1 } }])
  await manager.closeAll()
  await expect(current).resolves.toEqual({ behavior:'deny', message:CANCEL_MESSAGE })
})

test('실행기 하나가 종료 오류를 내도 나머지 실행과 승인 대기는 모두 정리한다', async () => {
  const { manager, runs } = setup()
  const views = await Promise.all([manager.open(DIR, null), manager.open(DIR + '-other', null)])
  for (const v of views) await manager.send(v.key, '시작')
  const waiting = runs.map(run => run.params.options.canUseTool('Read', {}, { signal:new AbortController().signal, toolUseID:'r' }))
  runs[0].close.mockImplementationOnce(() => { throw new Error('private') })
  await expect(manager.closeAll()).resolves.toBeUndefined()
  expect(await Promise.all(waiting)).toEqual(views.map(() => ({ behavior:'deny', message:CANCEL_MESSAGE })))
  expect(manager.activeCount()).toBe(0)
  await manager.closeAll()
  for (const run of runs) expect(run.close).toHaveBeenCalledOnce()
})

test('실행 전에 고른 모드는 시작 옵션으로 넘긴다', async () => {
  const { manager, runs } = setup()
  const view = await manager.open(DIR, null)
  await manager.setPermissionMode(view.key, 'plan')
  expect(view.permissionMode).toBe('plan')
  await manager.send(view.key, '계획만 세워줘')
  expect(runs[0].params.options.permissionMode).toBe('plan')
  expect(await manager.models(view.key)).toEqual([{ value: 'claude-opus-5-5', displayName: 'Opus 5.5', supportsAutoMode: true }])
  await manager.setModel(view.key, 'claude-opus-5-5')
  expect(runs[0].setModel).toHaveBeenCalledWith('claude-opus-5-5')
  await manager.setPermissionMode(view.key, 'acceptEdits')
  expect(runs[0].setPermissionMode).toHaveBeenCalledWith('acceptEdits')
})

test('result 오류는 오류 항목으로 나오고 세션은 살아 있다', async () => {
  const { manager, runs, sdk, added } = setup()
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '안녕')
  runs[0].emit({ type: 'system', subtype: 'session_state_changed', state: 'running' })
  runs[0].emit({ type: 'result', subtype: 'error_max_turns', is_error: true, errors: ['차례 한도를 넘었습니다'] })
  runs[0].emit({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
  await flush()
  expect(added(view.key).at(-1)).toMatchObject({ kind: 'error', text: '차례 한도를 넘었습니다' })
  expect(view.state).toBe('idle')
  expect(view.contextPercent).toBe(12) // 이번 차례에 context_usage가 없어서 getContextUsage로 채운다
  await manager.send(view.key, '다시')
  expect(sdk.query).toHaveBeenCalledTimes(1)
})

test('모양이 틀린 메시지가 와도 세션이 죽지 않는다', async () => {
  const { manager, runs, added } = setup()
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '안녕')
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
  runs[0].emit({ type: 'stream_event', parent_tool_use_id: null })
  runs[0].emit({ type: 'system' })
  runs[0].emit(null)
  runs[0].emit(assistant('a1', [{ type: 'text', text: '네' }]))
  await flush()
  quiet.mockRestore()
  expect(added(view.key).at(-1)).toMatchObject({ kind: 'assistant', text: '네' })
  expect(view.state).toBe('running')
})

test('중단 처리 도중 늦은 도구 승인 요청은 거절하고 다음 차례의 승인만 다시 받는다', async () => {
  const { manager, runs } = setup()
  const v = await manager.open(DIR,null)
  await manager.send(v.key,'실행')
  const run = runs[0]
  run.emit(init)
  const ask = () => run.params.options.canUseTool('Read', {}, { signal:new AbortController().signal, toolUseID:'read' })
  await manager.interrupt(v.key)
  const late = ask()
  expect(v.pending).toEqual([])
  await expect(late).resolves.toEqual({ behavior:'deny', message:CANCEL_MESSAGE })
  run.emit({ type:'result', subtype:'error_during_execution', is_error:true, errors:['작업을 중단했습니다.'] })
  run.emit(turnEnd[1])
  await flush()
  await manager.send(v.key,'다시')
  const current = ask()
  expect(v.pending.map(item => item.id)).toEqual(['read'])
  manager.answer(v.key,'read',{ kind:'allow' })
  await expect(current).resolves.toMatchObject({ behavior:'allow' })
  await manager.closeAll()
})

test('중단하면 SDK에 알리고 대기 요청을 푼다', async () => {
  const { manager, runs } = setup()
  const { key } = await manager.open(DIR, null)
  await manager.send(key, '안녕')
  const waiting = runs[0].params.options.canUseTool('Bash', {}, { signal: new AbortController().signal, toolUseID: 'r1' })
  await manager.interrupt(key)
  expect(runs[0].interrupt).toHaveBeenCalled()
  expect(await waiting).toEqual({ behavior: 'deny', message: CANCEL_MESSAGE })
})

// 폴더 /tmp/wwg-프로젝트의 기본값이 bedrock이고, 'or'는 키가 빠진 프로바이더인 가짜 저장소
function fakeProviders() {
  const kinds: Record<string, string> = { login: 'login', bedrock: 'bedrock', or: 'custom' }
  return {
    forSession: vi.fn((sessionId: string | null) => (sessionId === 'old' ? 'login' : 'bedrock')),
    remember: vi.fn(),
    has: vi.fn((id: string) => id in kinds),
    kind: vi.fn((id: string) => kinds[id]),
    env: vi.fn((id: string, base: Record<string, string>) => {
      if (id === 'or') throw new Error('OR: 키가 없습니다')
      return id === 'login' ? base : { ...base, CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'us-east-1' }
    }),
    redact: vi.fn((text: string) => text.replaceAll('sk-secret-123456', '••••')),
  }
}

test('새 Claude 세션은 폴더의 프로바이더로 뜨고 세션 id를 기억한다', async () => {
  const providers = fakeProviders()
  const { manager, runs } = setup({ providers })
  const view = await manager.open(DIR, null)
  expect(view.provider).toBe('bedrock')
  expect(providers.forSession).toHaveBeenCalledWith(null, DIR)
  await manager.send(view.key, '안녕')
  expect(runs[0].params.options.env).toMatchObject({ PATH: '/opt/homebrew/bin:/usr/bin', CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'us-east-1', CLAUDE_CODE_ENABLE_TODO_TOOLS: '1' })
  runs[0].emit(init)
  await flush()
  expect(providers.remember).toHaveBeenCalledWith('s1', 'bedrock')
})

test('쉬는 세션의 프로바이더를 바꾸면 다음 전송에서 새 환경으로 이어 한다', async () => {
  const providers = fakeProviders()
  const { manager, runs, sdk } = setup({ providers })
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '안녕')
  runs[0].emit(init)
  await flush()
  expect(() => manager.setProvider(view.key, 'login')).toThrow('실행 중에는')
  runs[0].emit({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
  await flush()
  expect(() => manager.setProvider(view.key, 'login')).toThrow('실행 중에는')
  runs[0].emit(turnEnd[0])
  await flush()
  expect(() => manager.setProvider(view.key, 'nope')).toThrow('모르는 사용 CLI')
  manager.setProvider(view.key, 'login')
  expect(runs[0].close).toHaveBeenCalled()
  expect(view.provider).toBe('login')
  expect(view.model).toBeNull()
  expect(providers.remember).toHaveBeenLastCalledWith('s1', 'login')
  await manager.send(view.key, '이어서')
  expect(sdk.query).toHaveBeenCalledTimes(2)
  expect(runs[1].params.options.resume).toBe('s1')
  expect(runs[1].params.options.env.CLAUDE_CODE_USE_BEDROCK).toBeUndefined()
})

test('지난 세션은 그 세션을 시작한 프로바이더로 연다', async () => {
  const { manager } = setup({ providers: fakeProviders(), sessions: [{ sessionId: 'old', summary: '예전', lastModified: NOW - 600_000 }] })
  await manager.list(DIR)
  const view = await manager.open(DIR, 'old')
  expect(view.provider).toBe('login')
})

test('프로바이더를 띄울 수 없으면 오류만 보이고 query를 부르지 않는다', async () => {
  const { manager, sdk, added } = setup({ providers: fakeProviders() })
  const view = await manager.open(DIR, null)
  manager.setProvider(view.key, 'or')
  await manager.send(view.key, '안녕')
  expect(sdk.query).not.toHaveBeenCalled()
  expect(view.state).toBe('error')
  expect(added(view.key).at(-1)).toMatchObject({ kind: 'error', text: 'OR: 키가 없습니다' })
  manager.setProvider(view.key, 'bedrock')
  await manager.send(view.key, '다시')
  expect(sdk.query).toHaveBeenCalledTimes(1)
})

test('로그인이 아닌 프로바이더의 인증 오류는 프로바이더 안내를 붙이고 키를 가린다', async () => {
  const { manager, runs, added } = setup({ providers: fakeProviders() })
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '안녕')
  runs[0].fail(new Error('Invalid API key: sk-secret-123456'))
  await flush()
  expect(added(view.key).at(-1)).toMatchObject({ kind: 'error', text: `Invalid API key: ••••\n${PROVIDER_HINT}` })
})

test('라이브러리가 있으면 요약을 시스템 프롬프트 뒤에 붙이고 도구를 함께 넘긴다', async () => {
  const library = vi.fn(() => ({ append: '# WWG library\n- pdf (skill): PDF를 읽는다', mcpServers: { wwg: { type: 'sdk', name: 'wwg' } }, allowedTools: ['mcp__wwg__load_skill'] }))
  const { manager, runs } = setup({ library })
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '안녕')
  const { options } = runs[0].params
  expect(library).toHaveBeenCalledWith('claude')
  expect(options.systemPrompt).toEqual({ type: 'preset', preset: 'claude_code', append: '# WWG library\n- pdf (skill): PDF를 읽는다' })
  expect(options.mcpServers).toEqual({ wwg: { type: 'sdk', name: 'wwg' } })
  expect(options.allowedTools).toEqual(['mcp__wwg__load_skill'])
})

test('라이브러리가 비어 있으면 옵션을 바꾸지 않는다', async () => {
  const { manager, runs } = setup({ library: () => ({}) })
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '안녕')
  const { options } = runs[0].params
  expect(options.systemPrompt).toEqual({ type: 'preset', preset: 'claude_code' })
  expect(options).not.toHaveProperty('mcpServers')
  expect(options).not.toHaveProperty('allowedTools')
})

test('describe는 알림에 쓸 제목과 폴더를 주고, 모르는 세션이면 null', async () => {
  const { manager } = setup()
  const { key } = await manager.open(DIR, null)
  expect(manager.describe(key)).toEqual({ title: NEW_SESSION_TITLE, dir: DIR })
  await manager.send(key, '화면 정리해줘')
  expect(manager.describe(key)?.title).toBe('화면 정리해줘')
  expect(manager.describe('nope')).toBeNull()
})

test('result의 누적 비용과 토큰을 세션 요약에 넣고 사용량 기록에 넘긴다', async () => {
  const record = vi.fn()
  const { manager, runs, patches } = setup({ usage: { record, of: () => null } })
  const view = await manager.open(DIR, null)
  expect(view.usage).toBeNull()
  await manager.send(view.key, '안녕')
  runs[0].emit(init)
  runs[0].emit({ type: 'result', subtype: 'success', is_error: false, result: '', total_cost_usd: 0.5, modelUsage: { m: { inputTokens: 100, outputTokens: 20, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } } })
  await flush()
  const usage = { costUsd: 0.5, inputTokens: 100, outputTokens: 20 }
  expect(patches(view.key).some((p) => JSON.stringify(p.usage) === JSON.stringify(usage))).toBe(true)
  expect(record).toHaveBeenCalledWith({ sessionId: 's1', workspace: DIR, provider: 'login', total: usage, fresh: true, now: NOW })
})

test('지난 세션을 열면 저장해 둔 사용량이 보이고, 이어 한 실행은 fresh가 아니다', async () => {
  const record = vi.fn()
  const { manager, runs } = setup({ sessions: [{ sessionId: 's1', summary: '로그인', lastModified: NOW - 600_000 }], messages: history, usage: { record, of: (id: string) => (id === 's1' ? { costUsd: 2, inputTokens: 5, outputTokens: 1 } : null) } })
  await manager.list(DIR)
  const view = await manager.open(DIR, 's1')
  expect(view.usage).toEqual({ costUsd: 2, inputTokens: 5, outputTokens: 1 })
  await manager.send(view.key, '이어서')
  runs[0].emit(init)
  runs[0].emit({ type: 'result', subtype: 'success', is_error: false, result: '', total_cost_usd: 2.5, modelUsage: {} })
  await flush()
  expect(record).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', fresh: false }))
  expect(view.usage).toEqual({ costUsd:2.5, inputTokens:5, outputTokens:1 })
  expect(view.turnUsage).toBeNull()
  runs[0].emit(turnEnd[1])
  await flush()
  await manager.send(view.key, '토큰만 보고')
  runs[0].emit({ ...turnEnd[0], modelUsage:{ m:{ inputTokens:7, outputTokens:2 } } })
  await flush()
  expect(view.usage).toEqual({ costUsd:2.5, inputTokens:7, outputTokens:2 })
  expect(view.turnUsage).toEqual({ inputTokens:2, outputTokens:1, totalTokens:3 })
  await manager.closeAll()
})

test('이미지를 붙여 보내면 이미지 블록과 글이 함께 간다', async () => {
  const { manager, runs, added } = setup()
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '이 화면 봐줘', [{ mediaType: 'image/png', data: 'aGk=' }])
  const sent: unknown[] = []
  for await (const m of runs[0].params.prompt) { sent.push(m.message.content); break }
  expect(sent[0]).toEqual([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGk=' } }, { type: 'text', text: '이 화면 봐줘' }])
  expect(added(view.key)[0]).toMatchObject({ kind: 'user', text: '이 화면 봐줘', images: 1 })
})

test('글 없이 이미지만 보낼 수 있고, 둘 다 없으면 보내지 않는다', async () => {
  const { manager, runs, added, sdk } = setup()
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '  ', [])
  expect(sdk.query).not.toHaveBeenCalled()
  await manager.send(view.key, '', [{ mediaType: 'image/jpeg', data: 'aGk=' }])
  for await (const m of runs[0].params.prompt) { expect(m.message.content).toEqual([{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'aGk=' } }]); break }
  expect(added(view.key)[0]).toMatchObject({ kind: 'user', text: '', images: 1 })
})

// 되돌리기와 갈래 나누기
const second = { type: 'user', uuid: 'u2', session_id: 's1', parent_tool_use_id: null, message: { role: 'user', content: '색을 바꿔줘' } }

test('보낸 글의 uuid가 대화 항목의 id가 되고 파일 체크포인트를 켠다', async () => {
  const { manager, runs, added } = setup()
  const { key } = await manager.open(DIR, null)
  await manager.send(key, '안녕')
  expect(runs[0].params.options.enableFileCheckpointing).toBe(true)
  const first = await (runs[0].params.prompt as AsyncIterable<{ uuid?: string }>)[Symbol.asyncIterator]().next()
  expect(first.value.uuid).toMatch(UUID)
  expect(added(key)[0].id).toBe(first.value.uuid)
})

test('파일 되돌리기는 바뀔 파일을 미리 보고 물은 뒤 되돌린다', async () => {
  const { manager, runs } = setup({ messages: history })
  await manager.open(DIR, 's1')
  const ask = vi.fn(async (_message: string) => true)
  expect(await manager.rewind('s1', 'u1', ask)).toBe('파일 2개를 되돌렸습니다.')
  expect(runs[0].params.options.resume).toBe('s1')
  expect(runs[0].rewindFiles.mock.calls).toEqual([['u1', { dryRun: true }], ['u1']])
  expect(ask.mock.calls[0][0]).toBe('파일 2개를 이 글을 보내기 전 상태로 되돌릴까요? (+3 −1)\na.ts\nb.ts')
})

test('파일 되돌리기를 취소하면 미리 보기만 하고 끝낸다', async () => {
  const { manager, runs } = setup({ messages: history })
  await manager.open(DIR, 's1')
  expect(await manager.rewind('s1', 'u1', async () => false)).toBeNull()
  expect(runs[0].rewindFiles).toHaveBeenCalledTimes(1)
})

test('Claude 파일 복원 확인 중 같은 폴더의 전송과 중복 복원을 막고 확인 뒤 시작된 작업을 다시 검사한다', async () => {
  const { manager, runs } = setup({ messages:history })
  const view = await manager.open(DIR, 's1')
  const other = await manager.open(DIR + '/nested', null)
  await expect(manager.rewind(view.key, 'u1', async () => {
    await expect(manager.send(other.key, '겹치는 요청')).rejects.toThrow('파일 복원')
    await expect(manager.rewind(view.key, 'u1', async () => true)).rejects.toThrow(REWIND_BUSY)
    runs[0].emit({ type:'system', subtype:'task_started', task_id:'build' })
    await flush()
    return true
  })).rejects.toThrow(REWIND_BUSY)
  expect(runs[0].rewindFiles).toHaveBeenCalledOnce()
  runs[0].emit({ type:'system', subtype:'background_tasks_changed', tasks:[] })
  await flush()
  await manager.send(other.key, '다음 요청')
  expect(runs).toHaveLength(2)
  await manager.closeAll()
})

test('작업만 남은 세션에서는 파일을 되돌리거나 프로바이더를 바꿔 실행을 끊지 않는다', async () => {
  const { manager, runs } = setup({ messages:history, providers:fakeProviders() })
  const v = await manager.open(DIR, 's1')
  await manager.send(v.key,'실행')
  runs[0].emit({ type:'system', subtype:'task_started', task_id:'ongoing' })
  turnEnd.forEach(runs[0].emit)
  await flush()
  expect(v.state).toBe('idle')
  await expect(manager.rewind(v.key,'u1',async () => true)).rejects.toThrow(REWIND_BUSY)
  expect(() => manager.setProvider(v.key,'login')).toThrow('실행 중에는')
  expect(runs[0].close).not.toHaveBeenCalled()
  await manager.closeAll()
})

test('체크포인트가 없거나 바뀐 파일이 없으면 묻지 않고 알린다', async () => {
  const { manager, runs } = setup({ messages: history })
  await manager.open(DIR, 's1')
  const ask = vi.fn(async () => true)
  await manager.send('s1', '이어서') // 실행을 띄운다
  runs[0].emit({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
  await flush()
  await expect(manager.rewind('s1', 'u1', ask)).rejects.toThrow(REWIND_BUSY)
  runs[0].emit(turnEnd[0])
  await flush()
  runs[0].rewindFiles.mockResolvedValueOnce({ canRewind: false })
  await expect(manager.rewind('s1', 'u1', ask)).rejects.toThrow(NO_CHECKPOINT)
  runs[0].rewindFiles.mockResolvedValueOnce({ canRewind: false, error: 'No file checkpoint found for this message.' })
  await expect(manager.rewind('s1', 'u1', ask)).rejects.toThrow(`${NO_CHECKPOINT} (No file checkpoint found for this message.)`)
  runs[0].rewindFiles.mockResolvedValueOnce({ canRewind: true, filesChanged: [] })
  expect(await manager.rewind('s1', 'u1', ask)).toBe('그 뒤로 바뀐 파일이 없습니다.')
  expect(ask).not.toHaveBeenCalled()
})

test('실행 중이거나 사용자 글이 아니면 되돌리지 않는다', async () => {
  const { manager, runs } = setup({ messages: history })
  await manager.open(DIR, 's1')
  await expect(manager.rewind('s1', 'a1:0', async () => true)).rejects.toThrow('잘못된 요청')
  await manager.send('s1', '이어서')
  await expect(manager.rewind('s1', 'u1', async () => true)).rejects.toThrow(REWIND_BUSY)
  expect(runs[0].rewindFiles).not.toHaveBeenCalled()
})

test('갈라내기는 그 글 앞까지의 대화로 새 세션을 열고 글을 돌려준다', async () => {
  const { manager, sdk } = setup({ messages: [...history, second], sessions: [{ sessionId: 'f1', summary: '갈래', lastModified: NOW }] })
  await manager.open(DIR, 's1')
  sdk.getSessionMessages.mockImplementation(async (id: string) => (id === 'f1' ? history : [...history, second]))
  const { view, text } = await manager.fork('s1', 'u2')
  expect(sdk.forkSession).toHaveBeenCalledWith('s1', { dir: DIR, upToMessageId: 'a1', title: '로그인 화면을 만들어줘 (갈래)' })
  expect(text).toBe('색을 바꿔줘')
  expect(view).toMatchObject({ key: 'f1', sessionId: 'f1', dir: DIR, title: '로그인 화면을 만들어줘 (갈래)' })
  expect(view.entries.map((e) => e.id)).toEqual(['u1', 'a1:0'])
  await manager.list(DIR) // 방금 만든 기록이라 목록에는 최근 것으로 나온다
  expect(manager.needsConfirm('f1')).toBe(false)
})

test('첫 글에서 갈라내면 빈 새 세션을 연다', async () => {
  const { manager, sdk } = setup({ messages: history })
  await manager.open(DIR, 's1')
  const { view, text } = await manager.fork('s1', 'u1')
  expect(sdk.forkSession).not.toHaveBeenCalled()
  expect(text).toBe('로그인 화면을 만들어줘')
  expect(view.key).toMatch(/^new:/)
  expect(view).toMatchObject({ sessionId: null, dir: DIR, entries: [] })
})

test('아직 기록에 없는 글에서는 갈라내지 않는다', async () => {
  const { manager, added } = setup({ messages: history })
  await manager.open(DIR, 's1')
  await manager.send('s1', '이어서')
  await expect(manager.fork('s1', added('s1')[0].id)).rejects.toThrow(NOT_SAVED_YET)
})

// 자동 압축: 다음 글을 보내기 직전에 판단한다
const sent = async (run: { params: { prompt: AsyncIterable<{ message: { content: unknown } }> } }, n: number) => {
  const it = run.params.prompt[Symbol.asyncIterator]()
  const out: unknown[] = []
  for (let i = 0; i < n; i++) out.push((await it.next()).value.message.content)
  return out
}
const LIMIT = { maxTokens: 100_000, idleMinutes: null }
const IDLE = { maxTokens: null, idleMinutes: 60 }

test('압축 여부 확인 중 프로세스를 닫으면 늦게 도착한 결과가 실행 상태를 남기지 않는다', async () => {
  const { manager, runs, sdk } = setup({ messages:history, compact:LIMIT })
  let release!: () => void
  sdk.query.mockImplementationOnce(params => {
    const run = fakeQuery(params)
    run.getContextUsage.mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve({ totalTokens:120_000 })
    }))
    runs.push(run)
    return run
  })
  const view = await manager.open(DIR, 's1')
  const sending = manager.send(view.key, '다음 글')
  await flush()
  expect(manager.isActive(view.key)).toBe(true)
  await manager.closeAll()
  release()
  await expect(sending).rejects.toThrow('종료')
  expect(view.state).toBe('idle')
  expect(manager.activeCount()).toBe(0)
  expect(runs[0].close).toHaveBeenCalledOnce()
  expect(await runs[0].params.prompt[Symbol.asyncIterator]().next()).toMatchObject({ done:true })
})

test('최대 길이를 넘은 대화는 다음 글 앞에 /compact를 먼저 보낸다', async () => {
  const { manager, runs } = setup({ messages: history, compact: LIMIT, context: { percentage: 60, totalTokens: 120_000 } })
  await manager.open(DIR, 's1')
  await manager.send('s1', '이어서')
  expect(await sent(runs[0], 2)).toEqual(['/compact', '이어서'])
})

test('최대 길이 아래면 글만 보낸다', async () => {
  const { manager, runs } = setup({ messages: history, compact: LIMIT, context: { percentage: 40, totalTokens: 80_000 } })
  await manager.open(DIR, 's1')
  await manager.send('s1', '이어서')
  await manager.send('s1', '하나 더')
  expect(await sent(runs[0], 2)).toEqual(['이어서', '하나 더'])
})

test('새 세션의 첫 글과 다른 에이전트의 세션은 압축을 따지지 않는다', async () => {
  const { manager, runs } = setup({ compact: LIMIT, context: { percentage: 60, totalTokens: 120_000 } })
  const { key } = await manager.open(DIR, null)
  await manager.send(key, '안녕')
  expect(runs[0].getContextUsage).not.toHaveBeenCalled()
  expect(await sent(runs[0], 1)).toEqual(['안녕'])
})

test('마지막 응답 뒤 오래 쉬었으면 다음 글 앞에 압축하고, 금방 보내면 묻지도 않는다', async () => {
  const { manager, runs, clock } = setup({ messages: history, compact: IDLE, context: { percentage: 25, totalTokens: 50_000 } })
  await manager.open(DIR, 's1')
  await manager.send('s1', '하나')
  runs[0].emit(init)
  runs[0].emit({ type: 'result', subtype: 'success', is_error: false, result: '' })
  await flush()
  runs[0].getContextUsage.mockClear()
  clock.now += 59 * 60_000
  await manager.send('s1', '둘')
  expect(runs[0].getContextUsage).not.toHaveBeenCalled()
  runs[0].emit({ type: 'result', subtype: 'success', is_error: false, result: '' })
  await flush()
  clock.now += 61 * 60_000
  await manager.send('s1', '셋')
  expect(await sent(runs[0], 4)).toEqual(['하나', '둘', '/compact', '셋'])
})

test('앱을 다시 켠 뒤에는 기록이 마지막으로 바뀐 때부터 쉰 시간을 잰다', async () => {
  const old = { sessionId: 's1', summary: '로그인', lastModified: NOW - 3 * 3_600_000 }
  const { manager, runs } = setup({ messages: history, sessions: [old], compact: IDLE, context: { percentage: 25, totalTokens: 50_000 } })
  await manager.list(DIR)
  await manager.open(DIR, 's1')
  await manager.send('s1', '이어서')
  expect(await sent(runs[0], 2)).toEqual(['/compact', '이어서'])
})

test('짧은 대화는 오래 쉬어도 압축하지 않는다', async () => {
  const old = { sessionId: 's1', summary: '로그인', lastModified: NOW - 3 * 3_600_000 }
  const { manager, runs } = setup({ messages: history, sessions: [old], compact: IDLE, context: { percentage: 15, totalTokens: 30_000 } })
  await manager.list(DIR)
  await manager.open(DIR, 's1')
  await manager.send('s1', '이어서')
  expect(await sent(runs[0], 1)).toEqual(['이어서'])
})

test('압축이 끝나기 전에 또 보내도 한 번만 압축하고, 끝나면 알림 글을 남긴다', async () => {
  const { manager, runs, added } = setup({ messages: history, compact: LIMIT, context: { percentage: 60, totalTokens: 120_000 } })
  await manager.open(DIR, 's1')
  await manager.send('s1', '하나')
  await manager.send('s1', '둘')
  expect(await sent(runs[0], 3)).toEqual(['/compact', '하나', '둘'])
  runs[0].emit({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 120_000, post_tokens: 9_300 } })
  await flush()
  expect(added('s1').at(-1)).toMatchObject({ kind: 'note', text: '최대 길이를 넘어 대화를 압축했습니다 (120.0k → 9.3k 토큰)' })
})

test('압축에 실패하면 까닭을 남기고 다음 글에서 다시 따진다', async () => {
  const { manager, runs, added } = setup({ messages: history, compact: LIMIT, context: { percentage: 60, totalTokens: 120_000 } })
  await manager.open(DIR, 's1')
  await manager.send('s1', '하나')
  runs[0].emit({ type: 'system', subtype: 'status', status: null, compact_result: 'failed', compact_error: 'Not enough messages to compact.' })
  await flush()
  expect(added('s1').at(-1)).toMatchObject({ kind: 'note', text: '대화를 압축하지 못했습니다: Not enough messages to compact.' })
  await manager.send('s1', '둘')
  expect(await sent(runs[0], 4)).toEqual(['/compact', '하나', '/compact', '둘'])
})

test.each([true,false])('사용량을 묻지 못하면 압축 없이 글을 보낸다 · 즉시 실패 %s', async immediate => {
  const { manager, runs, sdk } = setup({ messages: history, compact: LIMIT })
  sdk.query.mockImplementationOnce((params: Parameters<typeof fakeQuery>[0]) => {
    const q = fakeQuery(params)
    if (immediate) q.getContextUsage.mockImplementation(() => { throw new Error('사용량을 읽지 못했습니다.') })
    else q.getContextUsage.mockRejectedValue(new Error('x'))
    runs.push(q)
    return q
  })
  await manager.open(DIR, 's1')
  await manager.send('s1', '이어서')
  expect(await sent(runs[0], 1)).toEqual(['이어서'])
})

test('방금 압축한 대화는 줄지 않았어도 늘기 전에는 다시 압축하지 않고, 요약 글은 알림으로 겹쳐 남기지 않는다', async () => {
  const { manager, runs, added } = setup({ messages: history, compact: LIMIT, context: { percentage: 60, totalTokens: 120_000 } })
  await manager.open(DIR, 's1')
  await manager.send('s1', '하나')
  runs[0].emit({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 120_000, post_tokens: 115_000 } })
  runs[0].emit({ type: 'user', uuid: 'c1', parent_tool_use_id: null, message: { role: 'user', content: 'This session is being continued from a previous conversation that ran out of context.' } })
  runs[0].emit({ type: 'result', subtype: 'success', is_error: false, result: '' })
  await flush()
  expect(added('s1').filter((e) => e.kind === 'note')).toHaveLength(1)
  await manager.send('s1', '둘')
  expect(await sent(runs[0], 3)).toEqual(['/compact', '하나', '둘'])
})

test('압축하는 동안에는 화면 상태에 압축 중이라고 알린다', async () => {
  const { manager, runs } = setup({ messages: history })
  const view = await manager.open(DIR, 's1')
  await manager.send('s1', '이어서')
  runs[0].emit({ type: 'system', subtype: 'status', status: 'compacting' })
  await flush()
  expect(view.compacting).toBe(true)
  runs[0].emit({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 180_000, post_tokens: 20_000 } })
  await flush()
  expect(view.compacting).toBe(false)
  runs[0].emit({ type: 'system', subtype: 'status', status: 'compacting' })
  runs[0].emit({ type: 'system', subtype: 'status', status: null, compact_result: 'failed', compact_error: 'x' })
  await flush()
  expect(view.compacting).toBe(false)
})

const turnEnd = [{ type: 'result', subtype: 'success', is_error: false, result: '끝' }, { type: 'system', subtype: 'session_state_changed', state: 'idle' }]

test.each([undefined, '연결 지연', [null, '잠시 뒤 다시 시도하세요']].map(errors => ({ errors })))('오류 목록이 손상된 결과도 차례를 마치고 대기 질문을 한 번만 보낸다 · %j', async ({ errors }) => {
  const { manager, runs } = setup()
  const v = await manager.open(DIR, null)
  await manager.send(v.key, '첫 글')
  const run = runs[0]
  run.emit(init)
  await manager.send(v.key, '두 번째 글', [], false, undefined, undefined, DEFAULT_TEAM)
  run.emit(turnEnd[1])
  await flush()
  expect(v.state).toBe('running')
  expect(v.outbox?.items).toHaveLength(1)
  run.emit({ type:'result', subtype:'error_during_execution', is_error:true, errors })
  run.emit(turnEnd[1])
  await flush()
  expect(v.entries.filter(e => e.kind === 'error')).toHaveLength(1)
  expect(v.entries.filter(e => e.kind === 'user').map(e => e.text)).toEqual(['첫 글','두 번째 글'])
  expect(v.outbox).toBeUndefined()
  turnEnd.forEach(run.emit)
  await flush()
  expect(manager.activeCount()).toBe(0)
  await manager.closeAll()
})

test('사용량 조회와 저장이 모두 실패해도 다음 질문을 보내고 원본 오류를 기록하지 않는다', async () => {
  const secret = 'access_token=should-not-appear-in-logs'
  const record = vi.fn(() => { throw new Error(secret) })
  const { manager, runs } = setup({ usage:{ record, of:() => null } })
  const v = await manager.open(DIR, null)
  const output = vi.spyOn(console,'error').mockImplementation(() => {})
  try {
    await manager.send(v.key,'하나')
    const run = runs[0]
    run.emit(init)
    await manager.send(v.key,'둘',[],false,undefined,undefined,DEFAULT_TEAM)
    run.getContextUsage.mockImplementationOnce(() => { throw new Error(secret) })
    run.emit({ ...turnEnd[0], total_cost_usd:1 })
    run.emit(turnEnd[1])
    await flush()
    expect(v.entries.filter(e => e.kind === 'user').map(e => e.text)).toEqual(['하나','둘'])
    expect(record).toHaveBeenCalledOnce()
    expect(v.usage?.costUsd).toBe(1)
    expect(v.outbox).toBeUndefined()
    expect(output.mock.calls.flat().map(String).join(' ')).not.toContain(secret)
    run.emit({ ...turnEnd[0], total_cost_usd:2 })
    run.emit(turnEnd[1])
    await flush()
    expect(v.state).toBe('idle')
    expect(output.mock.calls.flat().map(String).join(' ')).not.toContain(secret)
  } finally {
    output.mockRestore()
    await manager.closeAll()
  }
})

test('두 질문을 한 응답으로 처리하면 남은 질문을 즉시 한 번만 전송한다', async () => {
  const { manager, runs } = setup()
  const v = await manager.open(DIR,null)
  await manager.send(v.key,'주제')
  await manager.send(v.key,'조건')
  const ids = v.entries.filter(e => e.kind === 'user').map(e => e.id)
  await manager.send(v.key,'다음',[],false,undefined,undefined,DEFAULT_TEAM)
  const run = runs[0]
  run.emit(init)
  run.emit({ ...turnEnd[0], user_message_uuids:ids, user_message_uuid:ids.at(-1) })
  run.emit(turnEnd[1])
  await flush()
  expect(v.outbox).toBeUndefined()
  expect(await sent(run,3)).toEqual(['주제','조건','다음'])
  await manager.closeAll()
})

test.each([false,true])('하나의 결과로 함께 처리한 글만 완료하고 후속 질문을 한 번 보낸다 · 오류 %s', async failed => {
  const { manager, runs } = setup()
  const v = await manager.open(DIR, null)
  for (const text of ['첫 글','두 번째','세 번째']) await manager.send(v.key,text)
  await manager.send(v.key,'후속',[],false,undefined,undefined,DEFAULT_TEAM)
  const [a,b,c] = v.entries.filter(e => e.kind === 'user').map(e => e.id)
  const run = runs[0]
  run.emit(init)
  const merged = { ...turnEnd[0], uuid:'첫 결과', user_message_uuid:c, user_message_uuids:[a,c,c,'다른 글'],
    ...(failed && { subtype:'error_during_execution', is_error:true, errors:['일시 오류'] }) }
  run.emit(merged)
  run.emit(turnEnd[1])
  await flush()
  expect(v.outbox?.items).toHaveLength(1)
  // 결과의 uuid가 바뀌었더라도 이미 처리한 입력을 다시 세지 않는다.
  run.emit({ ...merged, uuid:'재수신' })
  run.emit(turnEnd[1])
  await flush()
  expect(v.outbox?.items).toHaveLength(1)
  run.emit({ ...turnEnd[0], user_message_uuid:b })
  run.emit(turnEnd[1])
  await flush()
  expect(v.entries.filter(e => e.kind === 'user').map(e => e.text)).toEqual(['첫 글','두 번째','세 번째','후속'])
  expect(v.outbox).toBeUndefined()
  expect(v.entries.filter(e => e.kind === 'error')).toHaveLength(failed ? 1 : 0)
  run.emit({ ...merged, uuid:'다시' })
  run.emit(turnEnd[1])
  await flush()
  expect(v.state).toBe('running')
  run.emit({ ...turnEnd[0], user_message_uuid:v.turnId })
  run.emit(turnEnd[1])
  await flush()
  expect(manager.activeCount()).toBe(0)
  await manager.closeAll()
})

test('압축 명령과 본문은 서로 다른 식별자를 사용하고 각각의 결과가 있어야 전송을 재개한다', async () => {
  const { manager, runs } = setup({ messages:history, compact:LIMIT, context:{ percentage:60, totalTokens:120_000 } })
  const v = await manager.open(DIR, 's1')
  await manager.send(v.key, '이어서')
  const run = runs[0]
  const iterator = run.params.prompt[Symbol.asyncIterator]()
  const compact = (await iterator.next()).value
  const prompt = (await iterator.next()).value
  expect(compact.uuid).toMatch(UUID)
  expect(prompt.uuid).toBe(v.turnId)
  expect(prompt.uuid).not.toBe(compact.uuid)
  run.emit(init)
  await manager.send(v.key,'후속',[],false,undefined,undefined,DEFAULT_TEAM)
  run.emit({ ...turnEnd[0], user_message_uuid:compact.uuid })
  run.emit({ ...turnEnd[0], user_message_uuid:compact.uuid })
  run.emit(turnEnd[1])
  await flush()
  expect(v.outbox?.items).toHaveLength(1)
  run.emit({ ...turnEnd[0], user_message_uuid:prompt.uuid })
  run.emit(turnEnd[1])
  await flush()
  expect(v.outbox).toBeUndefined()
  expect(v.entries.filter(e => e.kind === 'user' && e.text === '후속')).toHaveLength(1)
  await manager.closeAll()
})

test('이전 결과의 UUID를 다시 받으면 진행 중인 다음 응답을 완료 처리하지 않는다', async () => {
  const { manager, runs } = setup()
  const v = await manager.open(DIR, null)
  for (const text of ['첫 글','둘째','마지막']) await manager.send(v.key,text,[],false,undefined,undefined,DEFAULT_TEAM)
  const run = runs[0]
  run.emit(init)
  const finish = (uuid:string) => {
    run.emit({ ...turnEnd[0], uuid })
    run.emit(turnEnd[1])
    return flush()
  }
  await finish('first')
  await finish('first')
  expect(v.entries.filter(e => e.kind === 'user').map(e=>e.text)).toEqual(['첫 글','둘째'])
  expect(v.outbox?.items).toHaveLength(1)
  await finish('second')
  expect(v.entries.filter(e => e.kind === 'user').map(e=>e.text)).toEqual(['첫 글','둘째','마지막'])
  expect(v.outbox).toBeUndefined()
  await finish('third')
  expect(manager.activeCount()).toBe(0)
  await manager.closeAll()
})

test.each([true,false])('압축 확인 중 중단한 대기 질문은 전송하거나 대화에 복제하지 않는다 · 중단 뒤 idle %s', async earlyIdle => {
  const { manager, runs } = setup({ compact:LIMIT })
  const view = await manager.open(DIR,null)
  await manager.send(view.key,'첫 글')
  const original = view.turnId
  const run = runs[0]
  run.emit(init)
  run.emit({ ...assistant('one',[{ type:'text',text:'답변' }]), context_usage:{ percentage:10 } })
  await flush()
  await manager.send(view.key,'한 번만',[],false,undefined,undefined,DEFAULT_TEAM)
  const id = view.outbox!.items[0].id
  let release!: () => void
  run.getContextUsage.mockImplementationOnce(() => new Promise(resolve => {
    release = () => resolve({ percentage:10, totalTokens:1000 })
  }))
  turnEnd.forEach(run.emit)
  await flush()
  expect(release).toBeTypeOf('function')
  await manager.interrupt(view.key)
  if (earlyIdle) {
    run.emit(turnEnd[1])
    await flush()
  }
  release()
  await flush()
  expect(view.outbox?.paused).toBeTruthy()
  expect(view.outbox?.items.map(q => q.id)).toEqual([id])
  expect(view.entries.filter(e => e.kind === 'user').map(e => e.text)).toEqual(['첫 글'])
  expect(view.turnId).toBe(original)
  await manager.followup(view.key,id,'resume')
  await flush()
  expect(view.entries.filter(e => e.kind === 'user').map(e => e.text)).toEqual(['첫 글','한 번만'])
  expect(view.outbox).toBeUndefined()
  turnEnd.forEach(run.emit)
  await flush()
  await manager.closeAll()
  expect(await sent(run,2)).toEqual(['첫 글','한 번만'])
})

test.each([true, false])('중단 후 전송은 현재 응답이 끝난 뒤 선택한 질문과 나머지를 한 번씩 보낸다 · idle 먼저 %s', async idleFirst => {
  const { manager, runs, added } = setup()
  const v = await manager.open(DIR, null)
  const send = (text:string) => manager.send(v.key, text, [], false, undefined, undefined, DEFAULT_TEAM)
  await send('진행 중')
  const run = runs[0]
  run.emit(init)
  await flush()
  await send('나중에')
  await send('먼저')
  await manager.followup(v.key, v.outbox!.items[1].id, 'now')
  expect(run.interrupt).toHaveBeenCalledOnce()
  const canceled = { type:'result', subtype:'error_during_execution', is_error:true, errors:['작업을 중단했습니다.'] }
  run.emit(idleFirst ? turnEnd[1] : canceled)
  await flush()
  const users = () => added(v.key).filter(e => e.kind === 'user').map(e => e.text)
  expect(users()).toEqual(['진행 중'])
  run.emit(idleFirst ? canceled : turnEnd[1])
  await flush()
  expect(users()).toEqual(['진행 중','먼저'])
  turnEnd.forEach(run.emit)
  await flush()
  expect(users()).toEqual(['진행 중','먼저','나중에'])
  expect(v.outbox).toBeUndefined()
  expect(v.entries.some(e => e.kind === 'error')).toBe(false)
  await manager.closeAll()
})

test('응답 오류 뒤에도 실행 중인 하위 작업까지 끝나면 다음 질문이 자동으로 나간다', async () => {
  const { manager, runs } = setup()
  const v = await manager.open(DIR, null)
  await manager.send(v.key, '시작')
  const run = runs[0]
  run.emit(init)
  run.emit({ type:'system', subtype:'task_started', task_id:'one', description:'빌드' })
  await manager.send(v.key, '이어서', [], false, undefined, undefined, DEFAULT_TEAM)
  run.emit({ type:'result', subtype:'error_during_execution', is_error:true, errors:['일시적인 오류'] })
  run.emit(turnEnd[1])
  await flush()
  expect(v.outbox?.items).toHaveLength(1)
  expect(v.outbox?.paused).toBeUndefined()
  run.emit({ type:'system', subtype:'task_notification', task_id:'one', status:'completed' })
  await flush()
  expect(v.entries.filter(e => e.kind === 'user').map(e => e.text)).toEqual(['시작','이어서'])
  expect(v.outbox).toBeUndefined()
  await manager.closeAll()
})

test('WWG가 스스로 띄운 세션은 일이 끝나면 프로세스를 닫고, 글을 보내면 같은 세션을 다시 띄운다', async () => {
  const { manager, runs } = setup()
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '정리해줘', [], true)
  runs[0].emit(init)
  runs[0].emit({ type: 'system', subtype: 'task_started', task_id: 't1', description: '빌드' })
  turnEnd.forEach(runs[0].emit)
  await flush()
  expect(runs[0].close).not.toHaveBeenCalled() // 그 세션이 띄운 작업이 아직 돈다
  runs[0].emit({ type: 'system', subtype: 'task_notification', task_id: 't1', status: 'completed' })
  await flush()
  expect(runs[0].close).toHaveBeenCalledTimes(1)
  expect(view.state).toBe('idle')
  // 사용자가 이어서 보낸 글은 닫지 않는다
  await manager.send(view.key, '고마워')
  expect(runs[1].params.options.resume).toBe('s1')
  runs[1].emit(init)
  turnEnd.forEach(runs[1].emit)
  await flush()
  expect(runs[1].close).not.toHaveBeenCalled()
})

test('스스로 띄운 세션도 차례의 결과가 오기 전에는 쉬는 상태만으로 닫지 않는다', async () => {
  const { manager, runs } = setup()
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '정리해줘', [], true)
  runs[0].emit(init)
  runs[0].emit({ type: 'system', subtype: 'session_state_changed', state: 'idle' }) // 결과 없이 쉬는 상태만 왔다
  await flush()
  expect(runs[0].close).not.toHaveBeenCalled()
  runs[0].emit(turnEnd[0])
  await flush()
  expect(runs[0].close).toHaveBeenCalledTimes(1)
})

test('글을 보내면 그 차례가 시작한 때를 알린다', async () => {
  const { manager } = setup()
  const view = await manager.open(DIR, null)
  expect(view.turnStartedAt).toBeUndefined()
  await manager.send(view.key, '안녕')
  expect(view.turnStartedAt).toBe(NOW)
})

const effortModels = [
  { value: 'default', displayName: '기본', description: '', supportsAutoMode: true, supportsEffort: true, supportedEffortLevels: ['low', 'high'] },
  { value: 'opus', resolvedModel: init.model, displayName: 'Opus', description: '', supportsAutoMode: true, supportsEffort: true, supportedEffortLevels: ['high', 'max'] },
  { value: 'small', displayName: '작은 모델', description: '', supportsAutoMode: false, supportsEffort: false, supportedEffortLevels: ['high'] },
]

function setupEffort() {
  const test = setup()
  test.sdk.query.mockImplementation((params) => {
    const run = fakeQuery(params)
    run.supportedModels.mockResolvedValue(effortModels)
    test.runs.push(run)
    return run
  })
  return test
}

test('대기 질문 강도 적용 오류는 자격 증명을 가리고 재시도는 원문을 한 번만 보낸다', async () => {
  const { manager, runs, events } = setupEffort()
  const view = await manager.open(DIR, null)
  await manager.models(view.key)
  await manager.send(view.key, '첫 글')
  const run = runs.at(-1)!
  run.emit(init)
  await flush()
  const text = '요청 원문 refresh_token=original-message-kept'
  await manager.send(view.key, text, [], false, undefined, 'high', DEFAULT_TEAM)
  const id = view.outbox!.items[0].id
  run.applyFlagSettings.mockRejectedValueOnce(new Error('설정 실패 refresh_token=cli-private-value'))
  turnEnd.forEach(run.emit)
  await flush()
  expect(view.outbox?.paused).toContain('설정 실패')
  expect(JSON.stringify(events)).not.toContain('cli-private-value')
  await manager.followup(view.key, id, 'resume')
  await flush()
  expect(view.outbox).toBeUndefined()
  expect(await sent(run,2)).toEqual(['첫 글',text])
  turnEnd.forEach(run.emit)
  await flush()
  await manager.closeAll()
})

test('Claude는 세션별로 고른 강도로 시작하고 실행 중 변경·거절·기본 복원을 반영한다', async () => {
  const { manager, runs } = setupEffort()
  const view = await manager.open(DIR, null)
  await manager.models(view.key)
  await manager.setModel(view.key, 'opus')
  const other = await manager.open(DIR, null)
  await expect(manager.setEffort(view.key, 'xhigh')).rejects.toThrow('잘못된 요청')
  await manager.setEffort(view.key, 'max')
  await manager.send(view.key, '안녕')
  expect(runs[1].params.options.effort).toBe('max')
  await manager.send(other.key, '다른 세션')
  expect(runs[2].params.options).not.toHaveProperty('effort')
  const run = runs[1]
  run.emit({ ...init, effort: 'high' })
  await flush()
  expect(view.effort).toBe('high')
  expect(view.effortChoices.map((c) => c.value)).toEqual(['high', 'max'])
  await manager.setEffort(view.key, 'max')
  expect(run.applyFlagSettings).toHaveBeenCalledWith({ effortLevel: 'max' })
  run.applyFlagSettings.mockRejectedValueOnce(new Error('거절'))
  await expect(manager.setEffort(view.key, 'high')).rejects.toThrow('거절')
  expect(view.effort).toBe('max')
  await manager.setEffort(view.key, null)
  expect(run.applyFlagSettings).toHaveBeenLastCalledWith({ effortLevel: null })
  expect(view.effort).toBeNull()
})

test('Claude 모델을 바꿀 때 지원하는 강도만 유지하고 나머지는 기본으로 돌린다', async () => {
  const { manager, runs } = setupEffort()
  const view = await manager.open(DIR, null)
  await manager.models(view.key)
  expect(view.effortChoices.map((c) => c.value)).toEqual(['low', 'high'])
  await manager.setEffort(view.key, 'low')
  await manager.setModel(view.key, 'opus')
  expect(view.effort).toBeNull()
  await manager.setEffort(view.key, 'high')
  await manager.setModel(view.key, '')
  expect(view.effort).toBe('high')
  await manager.send(view.key, '안녕')
  await manager.setModel(view.key, 'small')
  expect(runs[1].applyFlagSettings).toHaveBeenCalledWith({ effortLevel: null })
  expect(view).toMatchObject({ effort: null, effortChoices: [] })
  await expect(manager.setEffort(view.key, 'high')).rejects.toThrow('잘못된 요청')
})

test('Claude가 다시 알린 실제 강도와 모델에 맞춰 다음 실행의 강도도 갱신한다', async () => {
  const { manager, runs } = setupEffort()
  const view = await manager.open(DIR, null)
  await manager.setModel(view.key, 'opus')
  await manager.setEffort(view.key, 'max')
  await manager.send(view.key, '첫 글')
  runs[1].emit({ ...init, effort: 'high' })
  await flush()
  await manager.setModel(view.key, '')
  runs[1].fail(new Error('종료'))
  await flush()
  await manager.send(view.key, '다음 글')
  expect(runs[2].params.options.effort).toBe('high')
  runs[2].emit({ ...init, model: 'small' })
  await flush()
  expect(view).toMatchObject({ effort: null, effortChoices: [] })
  runs[2].emit({ ...init, effort: 'max' })
  runs[2].emit({ ...init, effort: null })
  await flush()
  expect(view.effort).toBeNull()
})

test.each(['provider','acp','invalidate','closed'])('모델 조회가 늦게 끝나도 이전 연결의 목록을 돌려주거나 적용하지 않는다 · %s', async mode => {
  const other = setup()
  const { manager, sdk, patches } = setup({ agents:{ fake:other.sdk }, providers:fakeProviders() })
  const acp = mode === 'acp'
  const view = await manager.open(DIR, null, acp ? 'fake' : 'claude')
  const q = acp ? other.runs[0] : fakeQuery({ prompt:{ async *[Symbol.asyncIterator]() {} }, options:{} })
  if (acp) { q.emit(init); await flush() }
  else sdk.query.mockReturnValueOnce(q)
  let complete!: () => void
  const original = await q.supportedModels()
  q.supportedModels.mockClear().mockImplementation(() => new Promise(resolve => { complete = () => resolve(original) }))
  const result = manager.models(view.key)
  await vi.waitFor(() => expect(q.supportedModels).toHaveBeenCalledOnce())
  if (mode === 'provider') manager.setProvider(view.key,'login')
  if (mode === 'acp') manager.setAgent(view.key,'claude')
  if (mode === 'invalidate') manager.invalidateModels('claude:bedrock')
  if (mode === 'closed') manager.agentChanged('claude',true)
  const count = patches(view.key).length
  complete()
  expect(await result).toEqual([])
  expect(patches(view.key)).toHaveLength(count)
  await manager.closeAll()
})

test('프로세스가 없는 Claude 세션도 모델 목록을 읽고, 고른 모델로 시작한다', async () => {
  const { manager, runs } = setup()
  const view = await manager.open(DIR, null)
  expect(await manager.models(view.key)).toEqual([{ value: 'claude-opus-5-5', displayName: 'Opus 5.5', supportsAutoMode: true }])
  // 목록만 묻는 실행을 잠깐 띄웠다 닫는다. 기록은 남기지 않는다
  expect(runs).toHaveLength(1)
  expect(runs[0].params.options).toMatchObject({ cwd: DIR, persistSession: false })
  expect(runs[0].close).toHaveBeenCalled()
  await manager.models(view.key)
  expect(runs).toHaveLength(1) // 한 번 읽은 목록은 기억한다
  await manager.setModel(view.key, 'claude-opus-5-5')
  expect(view.model).toBe('claude-opus-5-5')
  await manager.send(view.key, '안녕')
  expect(runs[1].params.options.model).toBe('claude-opus-5-5')
  expect(runs[1].params.options.persistSession).toBeUndefined()
})

test('대화가 없는 새 세션은 다른 CLI로 바꾸고, 대화를 시작한 뒤에는 막는다', async () => {
  const other = { query: vi.fn((params: Parameters<typeof fakeQuery>[0]) => fakeQuery(params)), listSessions: vi.fn(async () => []), getSessionMessages: vi.fn(async () => []) }
  const { manager, sdk } = setup({ agents: { fake: other } })
  const view = await manager.open(DIR, null)
  await manager.setModel(view.key, 'claude-opus-5-5')
  manager.setAgent(view.key, 'fake')
  expect(view).toMatchObject({ agent: 'fake', provider: null, model: null, sessionId: null })
  expect(other.query).toHaveBeenCalledTimes(1) // ACP 에이전트는 바꾸자마자 띄운다
  manager.setAgent(view.key, 'claude')
  expect(view).toMatchObject({ agent: 'claude', provider: 'login', model: null })
  expect(() => manager.setAgent(view.key, '없는-cli')).toThrow()
  await manager.send(view.key, '안녕')
  expect(sdk.query.mock.calls.at(-1)?.[0].options.model).toBeUndefined() // 다른 CLI에서 고른 모델을 끌고 오지 않는다
  expect(() => manager.setAgent(view.key, 'fake')).toThrow('대화를 시작한 세션')
  expect(view.agent).toBe('claude')
})

async function resumeFixture() {
  const other = setup({ sessions: [{ sessionId: 's1', summary: '지난 일', lastModified: NOW - 1000 }] })
  const app = setup({ agents: { fake: other.sdk } })
  await app.manager.list(DIR)
  const view = await app.manager.open(DIR, 's1')
  return { ...app, view, run: other.runs[0] }
}

test('ACP 복원은 묶어서 전달하고 초기화 후에는 새 답변을 곧바로 전송한다', async () => {
  const { manager, view, run, events, added } = await resumeFixture()
  run.emit({ type: 'user', message: { content: '질문' } })
  for (let i = 0; i < 600; i++) run.emit(assistant(String(i), [{ type: 'text', text: String(i) }]))
  run.emit(init)
  run.emit(assistant('new', [{ type: 'text', text: '새 답변' }]))
  await flush()
  expect(view.entries).toHaveLength(602)
  expect(added(view.key)).toEqual(view.entries)
  expect(view.summary.goal).toBe('질문')
  expect(view.entries[600]).toMatchObject({ text: '599' })
  const batches = events.flatMap(e => e.type === 'ops' ? [e.ops.length] : [])
  expect(batches).toEqual([256, 256, 89, 1])
  expect(events.findIndex(e => e.type === 'patch' && e.patch.summary)).toBeLessThan(events.findIndex(e => e.type === 'patch' && e.patch.model))
  await manager.closeAll()
})

test('ACP 초기화가 늦어지거나 중간에 실패해도 도착한 기록을 순서대로 한 번만 보낸다', async () => {
  const { manager, view, run, added } = await resumeFixture()
  run.emit({ type: 'user', message: { content: '질문' } })
  await vi.waitFor(() => expect(view.entries).toHaveLength(1))
  run.emit(assistant('last', [{ type: 'text', text: '기록 끝' }]))
  run.fail(new Error('복원 오류'))
  await vi.waitFor(() => expect(view.state).toBe('error'))
  expect(added(view.key)).toMatchObject([{ text: '질문' }, { text: '기록 끝' }, { kind: 'error' }])
  await manager.closeAll()
})

test('모델 변경 응답을 기다리는 동안 겹친 변경을 막고 입력은 새 모델에서 한 번씩 보낸다', async () => {
  const other = setup()
  const { manager, added } = setup({ agents:{fake:other.sdk} })
  const view = await manager.open(DIR,null,'fake')
  const run = other.runs[0]
  run.emit({ ...init,model:'old' })
  await flush()
  let ready!: () => void
  run.setModel.mockImplementationOnce(() => new Promise(resolve => { ready = resolve }))
  const changing = manager.setModel(view.key,'picked')
  await flush()
  expect(run.setModel).toHaveBeenCalledOnce()
  expect(manager.isActive(view.key)).toBe(true)
  await expect(manager.setModel(view.key,'other')).rejects.toThrow()
  await manager.send(view.key,'변경 중 첫 질문')
  await manager.send(view.key,'이어서')
  expect(view.outbox?.items).toHaveLength(2)
  expect(added(view.key)).toEqual([])
  ready()
  await changing
  await flush()
  expect(view.model).toBe('picked')
  expect(view.outbox?.items).toHaveLength(1)
  turnEnd.forEach(run.emit)
  await flush()
  expect(await sent(run,2)).toEqual(['변경 중 첫 질문','이어서'])
  expect(view.outbox).toBeUndefined()
  expect(added(view.key).filter(e => e.kind === 'user')).toHaveLength(2)
  await manager.closeAll()
})

test('모델 변경이 거절되면 대기 질문을 보관하고 명시적으로 재개한 뒤 한 번만 전달한다', async () => {
  const other = setup()
  const { manager, added } = setup({ agents:{fake:other.sdk} })
  const view = await manager.open(DIR,null,'fake')
  const run = other.runs[0]
  run.emit({ ...init,model:'old' })
  await flush()
  let fail!: (e:Error) => void
  run.setModel.mockImplementationOnce(() => new Promise((_resolve,reject) => { fail = reject }))
  const changing = manager.setModel(view.key,'unknown')
  await flush()
  await manager.send(view.key,'모델 확인 뒤')
  fail(new Error('거절 token=private-model'))
  await expect(changing).rejects.toThrow('거절')
  expect(view.outbox?.paused).toBeTruthy()
  expect(JSON.stringify(view.outbox)).not.toContain('private-model')
  expect(added(view.key)).toEqual([])
  const id = view.outbox!.items[0].id
  await manager.followup(view.key,id,'resume')
  await flush()
  expect(await sent(run,1)).toEqual(['모델 확인 뒤'])
  expect(added(view.key).filter(e => e.kind === 'user')).toHaveLength(1)
  expect(view.model).toBe('old')
  await manager.closeAll()
})

test('새 ACP 세션은 초기화 뒤에 고른 모델을 적용하고 기본 모델로 돌아갈 수 있다', async () => {
  const other = setup()
  const { manager } = setup({ agents: { fake: other.sdk } })
  const view = await manager.open(DIR, null, 'fake')
  const run = other.runs[0]
  const applied = manager.setModel(view.key, 'picked')
  await flush()
  expect(run.setModel).not.toHaveBeenCalled()
  run.emit({ ...init, model: 'original' })
  await applied
  expect(run.setModel).toHaveBeenCalledWith('picked')
  expect(view.model).toBe('picked')
  await manager.setModel(view.key, '')
  expect(run.setModel).toHaveBeenLastCalledWith('original')
  expect(view.model).toBe('original')
})

test('Claude Code에서 기본 모델을 고르면 지정한 모델을 지운다', async () => {
  const { manager, runs } = setup()
  const view = await manager.open(DIR, null)
  await manager.setModel(view.key, 'opus')
  await manager.setModel(view.key, '')
  expect(view.model).toBeNull()
  await manager.send(view.key, '안녕')
  expect(runs[0].params.options.model).toBeUndefined()
})

test('지난 세션은 다른 CLI로 바꿀 수 없다', async () => {
  const other = { query: vi.fn((params: Parameters<typeof fakeQuery>[0]) => fakeQuery(params)), listSessions: vi.fn(async () => []), getSessionMessages: vi.fn(async () => []) }
  const { manager } = setup({ agents: { fake: other }, sessions: [{ sessionId: 's1', summary: '지난 일', lastModified: NOW - 1000 }] })
  await manager.list(DIR)
  const view = await manager.open(DIR, 's1')
  expect(() => manager.setAgent(view.key, 'fake')).toThrow('대화를 시작한 세션')
})

test('사용 CLI의 Claude 연결 확인은 입력이나 ACP 초기화 이벤트 없이 기본 로그인으로 모델을 받는다', async () => {
  const providers = { env: (id: string) => ({ CONNECTION: id }), forSession: () => 'login' }
  const { manager, runs } = setup({ providers })
  expect(await manager.cliModels('claude', true)).toHaveLength(1)
  expect(runs[0].params.options.env.CONNECTION).toBe('login')
  expect(runs[0].params.options.persistSession).toBe(false)
  expect(runs[0].close).toHaveBeenCalledOnce()
})

test('세션 없이 Claude 연결별로 목록을 기억하고 다시 읽을 때만 새로 묻는다', async () => {
  const providers = { env: (id: string) => ({ CONNECTION: id }), forSession: () => 'login' }
  const { manager, runs } = setup({ providers })
  const list = await manager.cliModels('claude:login', false)
  expect(list).toEqual([{ value: 'claude-opus-5-5', displayName: 'Opus 5.5', supportsAutoMode: true }])
  const view = await manager.open(DIR, null)
  expect(await manager.models(view.key)).toEqual(list)
  await manager.cliModels('claude:p-1', false)
  await manager.cliModels('claude:login', true)
  expect(runs.map((q) => q.params.options.env.CONNECTION)).toEqual(['login', 'p-1', 'login'])
  for (const run of runs) {
    expect(run.params.options.persistSession).toBe(false)
    expect(run.close).toHaveBeenCalledOnce()
  }
})

test('손상된 SDK 모델 목록은 세션과 연결 확인의 캐시에 남기지 않는다', async () => {
  const { manager, sdk } = setup()
  const bad = fakeQuery({ prompt:{ async *[Symbol.asyncIterator]() {} }, options:{} })
  bad.supportedModels.mockResolvedValueOnce([{ value:'bad\nprivate-marker', displayName:'Bad', description:'', supportsAutoMode:true }])
  sdk.query.mockReturnValueOnce(bad)
  const view = await manager.open(DIR, null)
  await expect(manager.models(view.key)).rejects.toThrow('모델 목록 응답')
  expect(bad.close).toHaveBeenCalledOnce()
  expect(await manager.models(view.key)).toMatchObject([{ value:'claude-opus-5-5' }])
  expect(sdk.query).toHaveBeenCalledTimes(2)
})

test.each([
  { supportsAutoMode:'false' }, { supportsFastMode:1 }, { supportsEffort:'true' }, { resolvedModel:'' },
  { supportsEffort:true, supportedEffortLevels:['high','high'] }, { supportedEffortLevels:[null] },
])('모델 선택지로 변환하기 전 SDK 원본의 잘못된 지원 정보는 거절한다 · %j', async fields => {
  const { manager, sdk } = setup()
  const bad = fakeQuery({ prompt:{ async *[Symbol.asyncIterator]() {} }, options:{} })
  bad.supportedModels.mockResolvedValueOnce([{ value:'a', displayName:'A', description:'', ...fields }] as never)
  sdk.query.mockReturnValueOnce(bad)
  await expect(manager.cliModels('claude', true)).rejects.toThrow('모델 목록 응답')
  expect(bad.close).toHaveBeenCalledOnce()
  expect(await manager.cliModels('claude', false)).toMatchObject([{ value:'claude-opus-5-5' }])
  expect(sdk.query).toHaveBeenCalledTimes(2)
})

test('모델 목록은 진행 중인 조회를 공유하고 완료 5분 뒤와 시계 역행 시 갱신한다', async () => {
  const { manager, clock, runs } = setup()
  const load = () => manager.cliModels('claude:login', false)
  const pending = load()
  clock.now += 60_000
  expect(load()).toBe(pending)
  await pending
  clock.now += 299_999
  await load()
  expect(runs).toHaveLength(1)
  clock.now++
  await load()
  expect(runs).toHaveLength(2)
  clock.now--
  await load()
  expect(runs).toHaveLength(3)
})

test('이전에 시작한 모델 조회가 뒤늦게 실패해도 강제 갱신 결과를 보존한다', async () => {
  const { sdk, manager, runs } = setup()
  const q = fakeQuery({ prompt: { async *[Symbol.asyncIterator]() {} }, options: {} })
  let fail!: (error: Error) => void
  q.supportedModels.mockImplementation(() => new Promise((_, reject) => { fail = reject }))
  sdk.query.mockReturnValueOnce(q)
  const old = expect(manager.cliModels('claude', false)).rejects.toThrow('이전 계정')
  const fresh = manager.cliModels('claude', true)
  await fresh
  fail(new Error('이전 계정'))
  await old
  expect(manager.cliModels('claude', false)).toBe(fresh)
  expect(runs).toHaveLength(1)
  expect(manager.busyAgent('claude')).toBe(false)
})

test('Claude 연결마다 하네스 작업 상태를 함께 보호하고 설치본 변경 시 모든 연결의 모델을 다시 읽는다', async () => {
  const { manager, runs } = setup()
  const ids = ['claude:login','claude:p-1']
  const requests = ids.map(cli => manager.cliModels(cli,false))
  expect(manager.busyAgent('claude')).toBe(true)
  await Promise.all(requests)
  expect(manager.busyAgent('claude')).toBe(false)
  await Promise.all(ids.map(cli => manager.cliModels(cli,false)))
  expect(runs).toHaveLength(2)
  manager.agentChanged('claude',false,true)
  await Promise.all(ids.map(cli => manager.cliModels(cli,false)))
  expect(runs).toHaveLength(4)
})

test('종료 시 강제 새로고침 전후의 임시 모델 조회를 모두 닫고 늦은 목록을 캐시하지 않는다', async () => {
  const { sdk, manager } = setup()
  const queries = [1,2].map(() => {
    const q = fakeQuery({ prompt:{ async *[Symbol.asyncIterator]() {} }, options:{} })
    q.supportedModels.mockImplementation(() => new Promise(() => {}))
    sdk.query.mockReturnValueOnce(q)
    return q
  })
  const settled = Promise.allSettled([manager.cliModels('claude', false), manager.cliModels('claude', true)])
  expect(manager.busyAgent('claude')).toBe(true)
  await manager.closeAll()
  for (const q of queries) expect(q.close).toHaveBeenCalledOnce()
  expect((await settled).map(r => r.status)).toEqual(['rejected','rejected'])
  expect(manager.busyAgent('claude')).toBe(false)
  await expect(manager.cliModels('claude',false)).resolves.toHaveLength(1)
  expect(sdk.query).toHaveBeenCalledTimes(3)
  await manager.closeAll()
  for (const q of queries) expect(q.close).toHaveBeenCalledOnce()
})

test('모델 목록을 20초 안에 받지 못하면 닫고 다음에 다시 묻는다', async () => {
  vi.useFakeTimers()
  try {
    const { sdk, manager } = setup()
    const stuck = fakeQuery({ prompt: { async *[Symbol.asyncIterator]() {} }, options: {} })
    stuck.supportedModels.mockImplementation(() => new Promise(() => {}))
    sdk.query.mockReturnValueOnce(stuck)
    const failed = expect(manager.cliModels('claude:login', false)).rejects.toThrow('시간 초과')
    await vi.advanceTimersByTimeAsync(20_000)
    await failed
    expect(stuck.close).toHaveBeenCalledOnce()
    expect(await manager.cliModels('claude:login', false)).toHaveLength(1)
  } finally {
    vi.useRealTimers()
  }
})

test('백그라운드 작업은 현재 차례가 쉬어도 활성으로 세고 빈 목록이 오면 대기 질문을 한 번만 보낸다', async () => {
  const { manager, runs } = setup()
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '검사')
  const run = runs[0]
  run.emit(init)
  const snapshot = (tasks: unknown[]) => run.emit({ type:'system', subtype:'background_tasks_changed', tasks })
  snapshot([{ task_id:'검사', run_id:'01' }, { task_id:'감시', run_id:'02', ambient:true }])
  run.emit({ type:'system', subtype:'task_started', task_id:'검사', run_id:'01', is_backgrounded:false })
  turnEnd.forEach(run.emit)
  await flush()
  expect(view.state).toBe('idle')
  expect(manager.isActive(view.key)).toBe(true)
  expect(manager.busyAgent('claude')).toBe(true)
  expect(manager.activeCount()).toBe(1)
  await manager.send(view.key, '후속 질문', [], false, undefined, undefined, DEFAULT_TEAM)
  expect(view.outbox?.items).toHaveLength(1)
  run.emit({ type:'system', subtype:'background_tasks_changed', session_id:'다른 세션', tasks:[] })
  snapshot([{ task_id:'감시', run_id:'01', ambient:true }])
  await flush()
  expect(view.tasks).toMatchObject([{ id:'검사', status:'running' }])
  expect(view.outbox?.items).toHaveLength(1)
  snapshot([])
  snapshot([])
  run.emit({ type:'system', subtype:'task_started', task_id:'검사', run_id:'01' })
  await flush()
  expect(view.tasks).toEqual([])
  run.emit({ type:'system', subtype:'task_notification', task_id:'검사', run_id:'01', status:'completed' })
  await flush()
  expect(view.tasks).toEqual([])
  expect(view.outbox).toBeUndefined()
  expect(view.entries.filter(e => e.kind === 'user').map(e => e.text)).toEqual(['검사','후속 질문'])
  turnEnd.forEach(run.emit)
  await flush()
  expect(manager.activeCount()).toBe(0)
  await manager.closeAll()
})

test.each([null, undefined, false, '', ' ', 'other', 'wrong\nsecret-marker'])('이전 대화의 초기화 ID가 일치하지 않으면 원래 ID와 대기 질문을 유지한다 · %#', async id => {
  const { manager, runs } = setup({ messages:history })
  const v = await manager.open(DIR,'s1')
  await manager.send(v.key,'계속')
  await manager.send(v.key,'보관할 질문',[],false,undefined,undefined,DEFAULT_TEAM)
  const run = runs[0]
  run.emit({ ...assistant('before', [{ type:'text', text:'외부 대화' }]), session_id:'other' })
  run.emit({ ...init, session_id:id })
  run.emit({ ...assistant('after', [{ type:'text', text:'외부 대화' }]), session_id:'other' })
  await flush()
  expect(v.sessionId).toBe('s1')
  expect(v.state).toBe('error')
  expect(v.outbox?.items.map(item => item.preview)).toEqual(['보관할 질문'])
  expect(v.outbox?.paused).toBeTruthy()
  expect(run.close).toHaveBeenCalledOnce()
  expect(JSON.stringify(v.entries)).not.toMatch(/외부 대화|secret-marker/)
  await manager.followup(v.key,v.outbox!.items[0].id,'resume')
  await flush()
  expect(runs[1].params.options.resume).toBe('s1')
  runs[1].emit(init)
  turnEnd.forEach(runs[1].emit)
  await flush()
  expect(v.entries.filter(e => e.kind === 'user' && e.text === '보관할 질문')).toHaveLength(1)
  expect(v.outbox).toBeUndefined()
  await manager.closeAll()
})

test('다른 세션의 완료와 상태 알림으로 현재 질문이나 대기열을 끝내지 않는다', async () => {
  const { manager, runs } = setup()
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '시작')
  const run = runs[0]
  run.emit(init)
  await manager.send(view.key, '대기', [], false, undefined, undefined, DEFAULT_TEAM)
  const result = { ...turnEnd[0], uuid:'result' }
  run.emit({ ...assistant('external', [{ type:'text', text:'외부 대화' }]), session_id:'other' })
  run.emit({ type:'stream_event', session_id:'other', parent_tool_use_id:null,
    event:{ type:'content_block_delta', index:0, delta:{ type:'text_delta', text:'외부 스트림' } } })
  run.emit({ ...result, session_id:'other' })
  run.emit({ ...turnEnd[1], session_id:'other' })
  await flush()
  expect(view.outbox?.items).toHaveLength(1)
  expect(view.streamingText).toBe('')
  expect(view.entries.some(e => e.kind === 'assistant' && e.text === '외부 대화')).toBe(false)
  run.emit({ ...result, session_id:'s1' })
  await flush()
  expect(view.outbox?.items).toHaveLength(1)
  run.emit({ ...turnEnd[1], session_id:'s1' })
  await flush()
  expect(view.outbox).toBeUndefined()
  expect(view.entries.filter(e => e.kind === 'user').map(e => e.text)).toEqual(['시작','대기'])
  await manager.closeAll()
})

test('파일 복원 지점 준비 중 협업을 취소해도 리드가 실행 중으로 남지 않는다', async () => {
  let release!: () => void
  const { manager, runs } = setup({ turns:{ available:() => new Promise(resolve => {
    release = () => resolve(false)
  }) } })
  const view = await manager.open(DIR, null)
  manager.holdForTeam(view.key, 'team')
  const sending = manager.send(view.key, '계획', [], false, { id:'team', stage:'plan', instructions:'계획' })
  await flush()
  expect(manager.isActive(view.key)).toBe(true)
  await manager.releaseTeam('team', undefined, { status:'canceled', text:'중단' })
  release()
  await expect(sending).rejects.toThrow('중단')
  expect(view.teamId).toBeUndefined()
  expect(view.state).toBe('idle')
  expect(manager.activeCount()).toBe(0)
  expect(runs[0].close).toHaveBeenCalledOnce()
  expect(await runs[0].params.prompt[Symbol.asyncIterator]().next()).toMatchObject({ done:true })
})

test('협업을 취소하면 결과 뒤에 남은 리드의 백그라운드 작업을 닫고 질문을 보관한다', async () => {
  const { manager, runs } = setup()
  const view = await manager.open(DIR, null)
  manager.holdForTeam(view.key, 'team')
  await manager.send(view.key, '계획', [], false, { id:'team', stage:'plan', instructions:'계획' })
  runs[0].emit(init)
  runs[0].emit({ type:'system', subtype:'task_started', task_id:'계속' })
  turnEnd.forEach(runs[0].emit)
  await flush()
  await manager.send(view.key, '대기')
  await manager.releaseTeam('team', undefined, { status:'canceled', text:'중단' })
  await flush()
  expect(runs[0].close).toHaveBeenCalledOnce()
  expect(view.tasks).toEqual([])
  expect(view.outbox?.items).toHaveLength(1)
  expect(view.outbox?.paused).toBeTruthy()
  expect(view.teamId).toBeUndefined()
  await manager.followup(view.key, view.outbox!.items[0].id, 'resume')
  await flush()
  expect(runs).toHaveLength(2)
  expect(view.entries.filter(e => e.kind === 'user').map(e => e.text)).toEqual(['계획','대기'])
  await manager.closeAll()
})

test('도구 위임 도중 연결이 끊기면 하위 작업 실패와 아직 보내지 않은 질문을 함께 남긴다', async () => {
  const hooks: Parameters<SubagentHooks>[0][] = []
  const { manager, runs } = setup({ subagents: ctx => { hooks.push(ctx); return {} } })
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '위임')
  runs[0].emit({ ...init, supportsResume:true })
  hooks[0].sessionId?.({ id:'codex' }, 'worker')
  turnEnd.forEach(runs[0].emit)
  await flush()
  expect(manager.hasRunningWork()).toBe(true)
  await manager.send(view.key, '대기', [], false, undefined, undefined, DEFAULT_TEAM)
  runs[0].close()
  await flush()
  expect(view.subagents?.[0].state).toBe('error')
  expect(manager.hasRunningWork()).toBe(false)
  expect(view.outbox?.paused).toBeTruthy()
  expect(view.outbox?.items).toHaveLength(1)
  expect(view.health?.connection).toBe('lost')
  expect(view.state).toBe('error')
  await manager.closeAll()
})

test('재개한 작업에는 이전 실행의 늦은 종료 알림을 적용하지 않으며 일시중지되면 자동 세션을 닫는다', async () => {
  const { manager, runs } = setup()
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '검사', [], true)
  const run = runs[0]
  run.emit(init)
  const task = { type:'system', task_id:'one' }
  run.emit({ ...task, subtype:'task_started', run_id:'002', description:'재개' })
  run.emit({ ...task, subtype:'task_notification', run_id:'001', status:'failed' })
  run.emit({ ...task, subtype:'task_notification', reason:'unfinished_at_resume', status:'stopped' })
  run.emit({ ...task, subtype:'task_started', run_id:'001', description:'이전' })
  turnEnd.forEach(run.emit)
  await flush()
  expect(view.tasks).toEqual([{ id:'one', description:'재개', kind:'task', status:'running' }])
  expect(run.close).not.toHaveBeenCalled()
  run.emit({ ...task, subtype:'task_updated', run_id:'002', patch:{ status:'paused' } })
  await flush()
  expect(run.close).toHaveBeenCalledOnce()
  expect(view.tasks).toEqual([])
  await manager.closeAll()
})

test('화면에 표시되지 않는 21번째 실행이 남아 있으면 자동 세션을 일찍 닫지 않는다', async () => {
  const { manager, runs } = setup()
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '검사', [], true)
  const run = runs[0]
  run.emit(init)
  for (let i=0; i<21; i++) run.emit({ type:'system', subtype:'task_started', task_id:String(i) })
  turnEnd.forEach(run.emit)
  await flush()
  expect(view.tasks).toHaveLength(20)
  for (let i=1; i<21; i++) run.emit({ type:'system', subtype:'task_notification', task_id:String(i), status:'completed' })
  await flush()
  expect(view.tasks.map(t => t.id)).toEqual(['0'])
  expect(run.close).not.toHaveBeenCalled()
  run.emit({ type:'system', subtype:'task_notification', task_id:'0', status:'completed' })
  await flush()
  expect(run.close).toHaveBeenCalledOnce()
  await manager.closeAll()
})

test('실행 중인 하위 작업이 있으면 깨어 있고 프로세스 종료 후 재시작해도 이전 작업은 세지 않는다', async () => {
  const { manager, runs } = setup()
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '검사')
  runs[0].emit(init)
  runs[0].emit({ type: 'system', subtype: 'task_started', task_id: 'it', description: '빌드' })
  turnEnd.forEach(runs[0].emit)
  await flush()
  expect(view.state).toBe('idle')
  expect(manager.hasRunningWork()).toBe(true)
  runs[0].close()
  await flush()
  expect(manager.hasRunningWork()).toBe(false)
  expect(view.tasks).toEqual([])
  await manager.send(view.key, '다시 검사')
  runs[1].emit({ type: 'system', subtype: 'session_state_changed', state: 'requires_action' })
  await flush()
  expect(view.state).toBe('requires_action')
  expect(manager.hasRunningWork()).toBe(false)
  await manager.closeAll()
})

test('지난 세션의 이미지는 표시할 때만 원본을 읽고 세션 목록이나 대화 상태에 원본을 넣지 않는다', async () => {
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YQ==' } }
  const { manager } = setup({ messages: [assistant('pic', [image])] })
  const view = await manager.open(DIR, 's1')
  const entry = view.entries[0]
  expect(JSON.stringify(view)).not.toContain('YQ==')
  if (entry?.kind !== 'assistant' || !entry.picture) throw new Error('이미지 없음')
  expect(await manager.picture(view.key, entry.picture)).toEqual({ data: 'data:image/png;base64,YQ==' })
  const other = await manager.open(DIR, null)
  expect(await manager.picture(other.key, entry.picture)).toEqual({ problem: 'expired' })
})

test('Claude 세션은 기록을 읽고 새 요청과 모델 조회를 할 수 있다', async () => {
  const { manager, sdk, runs } = setup({ messages: history })
  const v = await manager.open(DIR, 's1')
  expect(v.entries.length).toBeGreaterThan(0)
  const fresh = await manager.open(DIR, null, 'claude')
  await manager.send(fresh.key, '안녕')
  expect(runs).toHaveLength(1)
  expect(await manager.models(fresh.key)).toEqual([{ value: 'claude-opus-5-5', displayName: 'Opus 5.5', supportsAutoMode: true }])
  expect(sdk.query).toHaveBeenCalled()
})

test('같은 목표를 각 도구와 답변마다 다시 보내지 않고 할 일 변경은 반영한다', async () => {
  const { manager, runs, patches } = setup()
  const { key } = await manager.open(DIR, null)
  const goal = '목표'.repeat(3000)
  await manager.send(key, goal)
  const q = runs[0]
  for (let i = 0; i < 12; i++) q.emit(assistant('a' + i, [{ type: 'text', text: '확인 ' + i }]))
  await flush()
  expect(patches(key).filter(p => p.summary).length).toBe(1)
  expect(patches(key).find(p => p.summary)?.summary?.goal).toBe(goal)
  for (const status of ['pending', 'pending', 'completed']) {
    q.emit(assistant('todo', [{ type: 'tool_use', id: 't', name: 'TodoWrite', input: { todos: [{ content: '확인', status }] } }]))
  }
  await flush()
  expect(patches(key).flatMap(p => p.summary ? [p.summary.todos[0]?.status] : [])).toEqual([undefined, 'pending', 'completed'])
})

test('이전 연결에서 늦게 끝난 패스트 모드 설정을 새 계정에 적용하지 않는다', async () => {
  const { manager, runs } = setup({ providers:fakeProviders() })
  const view = await manager.open(DIR,null)
  await manager.send(view.key, '질문')
  const q = runs[0]
  q.emit(init)
  turnEnd.forEach(msg => q.emit(msg))
  await flush()
  let finish!: () => void
  q.applyFlagSettings.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const pending = manager.setFastMode(view.key, true)
  await vi.waitFor(() => expect(q.applyFlagSettings).toHaveBeenCalledOnce())
  manager.setProvider(view.key, 'login')
  finish()
  await pending
  expect(view.fastMode).toBe(false)
  await manager.send(view.key,'다음')
  expect(runs[1].params.options.settings?.fastMode).toBeUndefined()
})

test('패스트 모드는 Claude 세션에서만 켜고, 다음 실행 옵션에도 넘긴다', async () => {
  const { manager, runs } = setup()
  const view = await manager.open(DIR, null)
  await manager.setFastMode(view.key, true)
  expect(view.fastMode).toBe(true)
  await manager.send(view.key, '빨리')
  expect(runs[0].params.options.settings).toEqual({ fastMode: true })
  await manager.setFastMode(view.key, false)
  expect(runs[0].applyFlagSettings).toHaveBeenCalledWith({ fastMode: false })
  expect(view.fastMode).toBe(false)
})

test('멘션한 스킬은 CLI에 맞는 안내를 글에 덧붙이고 화면의 글은 그대로 둔다', async () => {
  const skills = () => [{ name: 'pdf', kind: 'skill' as const, summary: 'PDF' }]
  const events: WwgEvent[] = []
  const runs: ReturnType<typeof fakeQuery>[] = []
  const sdk = { query: vi.fn((params: never) => { const q = fakeQuery(params as never); runs.push(q); return q }), listSessions: vi.fn(async () => []), getSessionMessages: vi.fn(async () => []) }
  const m = new SessionManager({ sdk: sdk as unknown as Sdk, env: {}, emit: (e) => events.push(e), readGit: async () => NO_GIT, skills })
  const v = await m.open(DIR, null)
  await m.send(v.key, '$pdf 파일을 요약해줘')
  const sent = await runs.at(-1)!.params.prompt[Symbol.asyncIterator]().next()
  expect(sent.value.message.content).toContain('$pdf 파일을 요약해줘')
  expect(sent.value.message.content).toContain('mcp__wwg__load_skill with skill "pdf"')
  const added = events.flatMap((e) => (e.type === 'ops' && e.key === v.key ? e.ops.flatMap((o) => (o.op === 'add' ? [o.entry] : [])) : []))
  expect(added.find((e) => e.kind === 'user')?.text).toBe('$pdf 파일을 요약해줘')
})

test('멈춘 하위 질문은 상위 답변을 막지 않으면서 상위 세션을 닫아 함께 잃지 않게 한다', async () => {
  const other = setup()
  const { manager, runs } = setup({ agents:{ codex:other.sdk }, sessions:[{ sessionId:'s1',summary:'상위',lastModified:1 }] })
  await manager.list(DIR)
  const parent = await manager.open(DIR,'s1')
  const child = await manager.openSubagent({ parent:parent.key, title:'검사', agent:'codex', task:'1차' })
  const run = other.runs[0]
  run.emit({ ...init,session_id:'child' })
  await flush()
  await manager.send(child.key,'다음 질문')
  const id = child.outbox!.items[0].id
  await manager.followup(child.key,id,'pause')
  turnEnd.forEach(run.emit)
  await flush()
  expect(parent.subagents?.[0].state).toBe('idle')
  expect(manager.busyAgent('claude')).toBe(true)
  const confirm = vi.fn(async () => false)
  await expect(manager.remove('s1',confirm)).rejects.toThrow('실행 중')
  expect(confirm).not.toHaveBeenCalled()
  await manager.send(parent.key,'이어서')
  expect(await sent(runs[0],1)).toEqual(['이어서'])
  turnEnd.forEach(runs[0].emit)
  await flush()
  expect(child.outbox?.items).toMatchObject([{ id, preview:'다음 질문' }])
  await manager.followup(child.key,id,'remove')
  expect(manager.activeCount()).toBe(0)
  expect(manager.busyAgent('claude')).toBe(false)
  await manager.closeAll()
})

test('수동 하위 세션의 승인과 백그라운드 작업이 모두 끝나기까지 부모 한 건만 활성으로 센다', async () => {
  const children: ReturnType<typeof fakeQuery>[] = []
  const agents = { codex:{ query(params: Parameters<typeof fakeQuery>[0]) {
    const run = fakeQuery(params)
    children.push(run)
    return run
  } } }
  const { manager, runs, clock } = setup({ agents })
  const parent = await manager.open(DIR, null)
  const launch = (title:string) => manager.openSubagent({ parent:parent.key, title, agent:'codex', task:title })
  const [first, second] = await Promise.all([launch('검사'), launch('검토')])
  children.forEach((run,i) => run.emit({ ...init, session_id:'child-' + i }))
  const answer = children[0].params.options.canUseTool('Bash', {}, { signal:new AbortController().signal, toolUseID:'a' })
  children[1].emit({ type:'system', subtype:'task_started', task_id:'build' })
  turnEnd.forEach(children[1].emit)
  await flush()
  expect(manager.isActive(parent.key)).toBe(true)
  expect(manager.busyAgent('claude')).toBe(true)
  expect(manager.activeCount()).toBe(1)
  expect(parent.subagents?.map(r => [r.key,r.state,r.endedAt])).toEqual([
    [first.key,'requires_action',undefined], [second.key,'running',undefined],
  ])
  await manager.send(parent.key, '결과를 모아 줘', [], false, undefined, undefined, DEFAULT_TEAM)
  expect(parent.outbox?.items).toHaveLength(1)
  manager.answer(first.key, first.pending[0].id, { kind:'deny' })
  await answer
  turnEnd.forEach(children[0].emit)
  await flush()
  expect(runs).toHaveLength(0)
  expect(manager.isActive(parent.key)).toBe(true)
  clock.now += 3000
  children[1].emit({ type:'system', subtype:'background_tasks_changed', tasks:[] })
  await flush()
  expect(parent.subagents?.[1]).toMatchObject({ state:'idle', endedAt:clock.now })
  expect(runs).toHaveLength(1)
  expect(parent.entries.filter(e => e.kind === 'user')).toHaveLength(1)
  turnEnd.forEach(runs[0].emit)
  await flush()
  expect(manager.activeCount()).toBe(0)
  await manager.closeAll()
})

test.each(['idle','result','background'])('하위 세션의 두 질문 사이에 상위 대기열을 먼저 진행하지 않는다 · %s', async order => {
  const children: ReturnType<typeof fakeQuery>[] = []
  const agents = { codex:{ query(params: Parameters<typeof fakeQuery>[0]) {
    const run = fakeQuery(params)
    children.push(run)
    return run
  } } }
  const { manager, runs, patches } = setup({ agents })
  const parent = await manager.open(DIR,null)
  const child = await manager.openSubagent({ parent:parent.key, title:'검사', agent:'codex', task:'1차' })
  const run = children[0]
  run.emit({ ...init, session_id:'child' })
  await flush()
  await manager.send(child.key,'2차')
  await manager.send(parent.key,'종합', [], false, undefined, undefined, DEFAULT_TEAM)
  expect(child.outbox?.items).toHaveLength(1)
  expect(parent.outbox?.items).toHaveLength(1)
  const start = patches(parent.key).length
  if (order === 'background') run.emit({ type:'system', subtype:'task_started', task_id:'one' })
  if (order === 'idle') [turnEnd[1],turnEnd[0]].forEach(run.emit)
  else turnEnd.forEach(run.emit)
  if (order === 'background') run.emit({ type:'system', subtype:'background_tasks_changed', tasks:[] })
  await flush()
  expect(runs).toHaveLength(0)
  expect(parent.outbox?.items).toHaveLength(1)
  expect(child.outbox).toBeUndefined()
  expect(patches(parent.key).slice(start).flatMap(p => p.subagents ?? []).every(r => r.state === 'running')).toBe(true)
  expect(manager.activeCount()).toBe(1)
  turnEnd.forEach(run.emit)
  await flush()
  expect(runs).toHaveLength(1)
  expect(parent.outbox).toBeUndefined()
  expect(parent.subagents?.[0].state).toBe('idle')
  expect(await sent(runs[0],1)).toEqual(['종합'])
  turnEnd.forEach(runs[0].emit)
  await flush()
  expect(manager.activeCount()).toBe(0)
  await manager.closeAll()
})

test('여러 팀과 독립 세션은 따로 세고 같은 팀의 리드와 담당자 세션은 한 번만 센다', async () => {
  const { manager } = setup()
  for (const team of ['first','second']) {
    const leader = await manager.open(DIR, null)
    manager.holdForTeam(leader.key, team)
    for (let i=0; i<2; i++) {
      const member = await manager.open(DIR, null, 'claude', { delegated:true })
      manager.holdForTeam(member.key, team)
      expect(manager.isActive(member.key)).toBe(true)
    }
  }
  const solo = await manager.open(DIR, null)
  await manager.send(solo.key,'독립 작업')
  expect(manager.activeCount()).toBe(3)
  await manager.releaseTeam('second')
  expect(manager.activeCount()).toBe(2)
  await manager.releaseTeam('first')
  expect(manager.activeCount()).toBe(1)
  await manager.closeAll()
})

test('위임 도구의 늦은 알림은 종료되거나 재연결한 부모를 다시 활성화하지 않는다', async () => {
  const hooks: Parameters<SubagentHooks>[0][] = []
  const { manager, runs, clock } = setup({ subagents: ctx => { hooks.push(ctx); return {} } })
  const parent = await manager.open(DIR, null)
  await manager.send(parent.key, '위임해 줘')
  const child = { id:'codex' }
  const first = hooks[0]
  first.sessionId?.(child, 'id')
  turnEnd.forEach(runs[0].emit)
  await flush()
  expect(manager.isActive(parent.key)).toBe(true)
  expect(manager.activeCount()).toBe(1)
  first.sessionDone?.(child, 'id')
  expect(manager.activeCount()).toBe(0)
  clock.now += 10
  first.sessionId?.(child, 'id')
  expect(parent.subagents).toHaveLength(1)
  expect(parent.subagents?.[0]).toMatchObject({ state:'running', startedAt:clock.now })
  runs[0].close()
  await flush()
  expect(parent.subagents?.[0]).toMatchObject({ state:'error', endedAt:clock.now })
  expect(manager.activeCount()).toBe(0)
  await manager.send(parent.key, '다시 위임')
  hooks[1].sessionId?.(child, 'id')
  first.sessionDone?.(child, 'id')
  first.sessionId?.(child, '이전 실행')
  expect(parent.subagents).toHaveLength(1)
  expect(parent.subagents?.[0].state).toBe('running')
  await manager.closeAll()
  expect(parent.subagents?.[0].state).toBe('error')
  expect(manager.activeCount()).toBe(0)
})

test('부모가 사라지면 폴더 상태를 읽던 하위 세션이 뒤늦게 시작하지 않는다', async () => {
  const query = vi.fn(fakeQuery)
  const { manager, events } = setup({ agents:{ codex:{ query } } })
  const parent = await manager.open(DIR, null)
  const opening = manager.openSubagent({ parent:parent.key, agent:'codex', title:'확인', task:'검사' })
  manager.agentChanged('claude', true)
  await expect(opening).rejects.toThrow()
  expect(query).not.toHaveBeenCalled()
  expect(events.some(e => e.type === 'opened')).toBe(false)
  expect(manager.activeCount()).toBe(0)
})

test('하위 에이전트 세션을 새로 열어 작업을 맡기고, 끝나면 부모 목록에 결과를 남긴다', async () => {
  const childRun = { params: null as unknown as { options: Record<string, unknown>; prompt: AsyncIterable<{ message: { content: unknown } }> } }
  const agents = {
    codex: {
      query: vi.fn((params: { options: Record<string, unknown>; prompt: AsyncIterable<{ message: { content: unknown } }> }) => {
        childRun.params = params
        const items: unknown[] = []
        let woke = false
        let wake: (() => void) | null = null
        const put = (m: unknown) => { items.push(m); woke = true; wake?.() }
        void (async () => {
          for await (const u of params.prompt) {
            void u
            put({ type: 'assistant', parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: '하위 답변' }] } })
            put({ type: 'result', subtype: 'success', is_error: false, result: '' })
            put({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
          }
        })()
        return {
          interrupt: vi.fn(async () => {}), setModel: vi.fn(async () => {}), setPermissionMode: vi.fn(async () => {}), supportedModels: vi.fn(async () => []),
          getContextUsage: vi.fn(async () => ({ percentage: 0 })),
          async *[Symbol.asyncIterator]() {
            for (;;) {
              if (items.length) yield items.shift()
              else if (woke) return
              else await new Promise<void>((r) => (wake = r))
            }
          },
          close: vi.fn(() => put({ type: 'system', subtype: 'session_state_changed', state: 'idle' })),
        }
      }),
      listSessions: vi.fn(async () => []),
      getSessionMessages: vi.fn(async () => []),
    },
  }
  const { manager, runs } = setup({ agents })
  const parent = await manager.open(DIR, null)
  await manager.send(parent.key, '부탁해')
  runs[0].emit(init)
  await flush()
  parent.entries.unshift(...Array.from({ length: 10 }, (_, i) => ({ kind: 'assistant' as const, id: 'a' + i, text: '이전 글 ' + i })))
  parent.entries.push({ kind: 'user', id: 'image', text: '', images: 1 })
  const child = await manager.openSubagent({ parent: parent.key, title: '조사', agent: 'codex', task: '확인해줘' })
  expect(child.parentKey).toBe(parent.key)
  expect(child.subagent).toBe(true)
  expect(child.title).toBe('조사')
  expect(child.entries.some((e) => e.kind === 'user' && e.text === '확인해줘')).toBe(true)
  // 부모 대화의 최근 맥락이 시스템 프롬프트에 붙는다
  const sp = childRun.params.options.systemPrompt as { append?: string }
  expect(sp.append).toContain('# 부모 세션 맥락')
  expect(sp.append).toContain('부탁해')
  expect(sp.append).not.toContain('이전 글 2')
  expect(sp.append).toContain('이전 글 3\n- 에이전트: 이전 글 4')
  expect(sp.append).toContain('이전 글 9\n- 사용자: 부탁해')
  expect(parent.subagents?.[0]).toMatchObject({ key: child.key, title: '조사', agent: 'codex' })
  await vi.waitFor(() => expect(child.state).toBe('idle'))
  expect(parent.subagents?.[0]?.state).toBe('idle')
  expect(parent.subagents?.[0]?.endedAt).toBeDefined()
  expect(child.entries.some((e) => e.kind === 'assistant' && e.text === '하위 답변')).toBe(true)
  await manager.closeAll()
})

test('한 번 묻고 답만 받는 임시 세션은 기록을 남기지 않고 끝나면 정리한다', async () => {
  const { manager, runs, events } = setup()
  const pending = manager.ask('팀을 구성해줘', { dir: DIR, agent: 'claude' })
  await flush()
  expect(runs).toHaveLength(1)
  expect(runs[0].params.options.persistSession).toBe(false)
  runs[0].emit(init)
  runs[0].emit(assistant('a1', [{ type: 'text', text: '{"summary":"ok"}' }]))
  runs[0].emit({ type: 'result', subtype: 'success', is_error: false, result: '{"summary":"ok"}' })
  runs[0].emit({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
  await expect(pending).resolves.toBe('{"summary":"ok"}')
  expect(events.some((e) => e.type === 'gone')).toBe(true)
  expect(manager.activeCount()).toBe(0)
})

test('임시 세션이 오류로 끝나거나 답이 없으면 오류를 돌려준다', async () => {
  const { manager, runs } = setup()
  const failed = manager.ask('질문', { dir: DIR, agent: 'claude' })
  await flush()
  runs[0].emit({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['한도 초과'] })
  runs[0].emit({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
  await expect(failed).rejects.toThrow('한도 초과')
  const empty = manager.ask('질문', { dir: DIR, agent: 'claude' })
  await flush()
  runs[1].emit({ type: 'result', subtype: 'success', is_error: false, result: '' })
  runs[1].emit({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
  await expect(empty).rejects.toThrow('AI가 답하지 않았습니다')
})

test.each([true,false])('임시 질의는 SDK가 확정한 답을 우선한다 · 중간 답변 %s', async intermediate => {
  const { manager, runs } = setup()
  const pending = manager.ask('팀 구성', { dir:DIR, agent:'claude' })
  await flush()
  const run = runs[0]
  run.emit(init)
  if (intermediate) run.emit(assistant('early', [{ type:'text', text:'{"summary":"검토 중"}' }]))
  run.emit({ type:'result', subtype:'success', is_error:false, result:'{"summary":"확정"}' })
  run.emit(turnEnd[1])
  await expect(pending).resolves.toBe('{"summary":"확정"}')
  expect(run.close).toHaveBeenCalledOnce()
})

test('임시 질의 도중 받은 배정안은 최종 결과가 실패했을 때 사용하지 않는다', async () => {
  const { manager, runs } = setup()
  const pending = manager.ask('팀 구성', { dir:DIR, agent:'claude' })
  await flush()
  const run = runs[0]
  run.emit(init)
  run.emit(assistant('early', [{ type:'text', text:'{"tasks":[{"task":"미완성"}]}' }]))
  run.emit({ type:'result', subtype:'error_during_execution', is_error:true, errors:['접속이 끊어졌습니다'] })
  run.emit(turnEnd[1])
  await expect(pending).rejects.toThrow('접속이 끊어졌습니다')
  expect(run.close).toHaveBeenCalledOnce()
  expect(manager.activeCount()).toBe(0)
})

test.each(['model','interrupt','closeAll'])('임시 질의의 초기 설정·중단이 대기해도 세션과 타이머를 정리한다 · %s', async mode => {
  vi.useFakeTimers()
  try {
    const { manager, sdk } = setup()
    const q = fakeQuery({ prompt:{ async *[Symbol.asyncIterator]() {} }, options:{} })
    if (mode === 'model') q.setModel.mockImplementationOnce(() => new Promise(() => {}))
    if (mode === 'interrupt') q.interrupt.mockImplementationOnce(() => new Promise(() => {}))
    sdk.query.mockReturnValueOnce(q)
    const status = vi.fn()
    const pending = manager.ask('질문', { dir:DIR, agent:'claude', model:mode === 'model' ? 'opus' : null, timeoutMs:500 })
    const done = pending.then(() => status('성공'), err => status(err.message))
    await vi.advanceTimersByTimeAsync(1)
    if (mode === 'model') expect(q.setModel).toHaveBeenCalledOnce()
    if (mode === 'closeAll') await manager.closeAll()
    await vi.advanceTimersByTimeAsync(mode === 'closeAll' ? 10 : 500)
    expect(status).toHaveBeenCalledWith(expect.stringContaining(mode === 'closeAll' ? '중단' : '시간이 초과'))
    await done
    expect(q.close).toHaveBeenCalledOnce()
    expect(manager.activeCount()).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

test('협업 검토 세션은 Claude 읽기 도구만 제공하고 권한 변경과 재위임을 막는다', async () => {
  const { manager, runs } = setup({ library: () => ({ allowedTools: ['Bash'], append: '숨은 지시' }) })
  const v = await manager.open(DIR, null, 'claude', { delegated: true, reviewOnly: true })
  manager.holdForTeam(v.key, 'team')
  await manager.send(v.key, '검토해 주세요', [], false, { id: 'team', stage: 'review', instructions: '독립 검토' })
  const { options } = runs[0].params
  expect(options.permissionMode).toBe('plan')
  expect(options.tools).toEqual(['Read', 'Grep', 'Glob'])
  expect(options.allowedTools).toBeUndefined()
  expect(options.mcpServers).toBeUndefined()
  await expect(options.canUseTool('Write', {}, {})).resolves.toMatchObject({ behavior: 'deny' })
  await expect(options.canUseTool('Bash', {}, {})).resolves.toMatchObject({ behavior: 'deny' })
  await expect(manager.setPermissionMode(v.key, 'default')).rejects.toThrow('독립 검토')
  await manager.releaseTeam('team')
  expect(runs[0].close).toHaveBeenCalled()
})

test('풀 액세스는 해당 Claude 대화의 확인 후에만 켜지고 해제하면 기존 프로세스와 권한을 폐기한다', async () => {
  const confirmAccess = vi.fn(async (_msg:string, _btn:string) => true).mockResolvedValueOnce(false)
  const {manager,runs} = setup({confirmAccess})
  const view = await manager.open(DIR,null)
  await manager.setPermissionMode(view.key,'fullAccess')
  expect(view.permissionMode).toBeNull()
  expect(confirmAccess.mock.calls[0][0]).toContain(DIR)
  expect(confirmAccess.mock.calls[0][1]).toBe('풀 액세스 켜기')
  await manager.setPermissionMode(view.key,'fullAccess')
  await manager.send(view.key,'첫 글')
  expect(runs[0].params.options).toMatchObject({permissionMode:'bypassPermissions',allowDangerouslySkipPermissions:true})
  runs[0].emit({...init,permissionMode:'bypassPermissions'})
  runs[0].emit({type:'result',subtype:'success',is_error:false,result:'완료'})
  runs[0].emit({type:'system',subtype:'session_state_changed',state:'idle'})
  await vi.waitFor(()=>expect(view.state).toBe('idle'))
  expect(view.permissionMode).toBe('fullAccess')
  const other = await manager.open(DIR,null)
  await manager.send(other.key,'다른 세션')
  expect(runs[1].params.options).not.toHaveProperty('allowDangerouslySkipPermissions')
  await manager.setPermissionMode(view.key,'default')
  expect(runs[0].close).toHaveBeenCalledOnce()
  await manager.send(view.key,'두 번째 글')
  expect(runs[2].params.options).toMatchObject({resume:'s1',permissionMode:'default'})
  expect(runs[2].params.options).not.toHaveProperty('allowDangerouslySkipPermissions')
  await manager.closeAll()
})

test('Claude 승인 대기 중 풀 액세스는 현재 요청과 백그라운드 작업을 보존하고 다음 실행부터 적용한다', async () => {
  const { manager, runs } = setup({ confirmAccess: async () => true })
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '작업')
  const run = runs[0]
  const answer = run.params.options.canUseTool('Edit', {}, { signal: new AbortController().signal, toolUseID: 'edit' })
  await manager.setPermissionMode(view.key, 'fullAccess')
  run.emit(init)
  run.emit({ type: 'system', subtype: 'task_started', task_id: 't1', description: '빌드' })
  await flush()
  expect(view).toMatchObject({ state: 'requires_action', permissionMode: 'fullAccess', turnPermissionMode: 'default' })
  expect(view.pending.map(p => p.id)).toEqual(['edit'])
  expect(run.params.options).not.toHaveProperty('allowDangerouslySkipPermissions')
  expect(run.setPermissionMode).not.toHaveBeenCalled()
  manager.answer(view.key, 'edit', { kind: 'deny' })
  expect(await answer).toMatchObject({ behavior: 'deny' })
  turnEnd.forEach(run.emit)
  await flush()
  expect(run.close).not.toHaveBeenCalled()
  run.emit({ type: 'system', subtype: 'task_notification', task_id: 't1', status: 'completed' })
  await flush()
  expect(run.close).toHaveBeenCalledOnce()
  expect(view.turnPermissionMode).toBeUndefined()
  await manager.send(view.key, '이어가기')
  expect(runs[1].params.options).toMatchObject({ resume: 's1', permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true })
  await manager.closeAll()
})

test('Claude 풀 액세스는 답변 도중 낮출 수 있고 다음 프로세스에는 우회 옵션이 남지 않는다', async () => {
  const { manager, runs } = setup({ confirmAccess: async () => true })
  const view = await manager.open(DIR, null)
  await manager.setPermissionMode(view.key, 'fullAccess')
  await manager.send(view.key, '작업')
  runs[0].emit({ ...init, permissionMode: 'bypassPermissions' })
  await flush()
  await manager.setPermissionMode(view.key, 'default')
  expect(runs[0].setPermissionMode).toHaveBeenCalledWith('default')
  expect(view.permissionMode).toBe('default')
  expect(runs[0].close).not.toHaveBeenCalled()
  turnEnd.forEach(runs[0].emit)
  await flush()
  expect(runs[0].close).toHaveBeenCalledOnce()
  await manager.send(view.key, '다음 글')
  expect(runs[1].params.options).not.toHaveProperty('allowDangerouslySkipPermissions')
  await manager.closeAll()
})

test('예약한 풀 액세스를 취소할 수 있고 Claude가 다른 모드를 반환하면 실제 모드를 표시한다', async () => {
  const { manager, runs } = setup({ confirmAccess: async () => true })
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '작업')
  runs[0].emit(init)
  await flush()
  await manager.setPermissionMode(view.key, 'fullAccess')
  await manager.setPermissionMode(view.key, 'default')
  expect(view.turnPermissionMode).toBeUndefined()
  expect(runs[0].setPermissionMode).not.toHaveBeenCalled()
  await manager.setPermissionMode(view.key, 'fullAccess')
  runs[0].setPermissionMode.mockRejectedValueOnce(new Error('권한 변경 거부'))
  await expect(manager.setPermissionMode(view.key, 'auto')).rejects.toThrow('권한 변경 거부')
  expect(view.permissionMode).toBe('default')
  expect(view.turnPermissionMode).toBeUndefined()
  runs[0].setPermissionMode.mockResolvedValueOnce({ mode: 'plan' })
  await expect(manager.setPermissionMode(view.key, 'auto')).rejects.toThrow('다른 모드')
  expect(view.permissionMode).toBe('plan')
  runs[0].emit({ type: 'system', subtype: 'status', status: null, permissionMode: 'acceptEdits' })
  turnEnd.forEach(runs[0].emit)
  await flush()
  expect(view.permissionMode).toBe('acceptEdits')
  expect(runs[0].close).not.toHaveBeenCalled()
  await manager.closeAll()
})

test('확인창을 띄운 동안 중복 변경과 전송을 막고, 검토 세션 및 확인창 없는 환경은 권한을 높이지 않는다', async () => {
  let finish!: (answer:boolean)=>void
  const confirmAccess = vi.fn(() => new Promise<boolean>(resolve => {finish=resolve}))
  const {manager,runs} = setup({confirmAccess})
  const v=await manager.open(DIR,null)
  const changing = manager.setPermissionMode(v.key,'fullAccess')
  await expect(manager.setPermissionMode(v.key,'fullAccess')).rejects.toThrow()
  await expect(manager.send(v.key,'대기 중')).rejects.toThrow('권한 모드')
  finish(false)
  await changing
  expect(v.permissionMode).toBeNull()
  expect(runs).toHaveLength(0)
  const review=await manager.open(DIR,null,'claude',{delegated:true,reviewOnly:true})
  await expect(manager.setPermissionMode(review.key,'fullAccess')).rejects.toThrow('독립 검토')
  expect(confirmAccess).toHaveBeenCalledOnce()
  const other = setup()
  const view = await other.manager.open(DIR,null)
  await other.manager.setPermissionMode(view.key,'fullAccess')
  expect(view.permissionMode).toBeNull()
  await expect(other.manager.setPermissionMode(view.key,'allowAll')).rejects.toThrow('지원하지 않는')
})

test('SDK 중단 호출 자체가 멎어도 제한 시간에 정리하고 늦게 도착한 이벤트는 격리한다', async () => {
  const { manager, runs } = setup()
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '멈춤')
  runs[0].emit(init)
  await flush()
  vi.useFakeTimers()
  try {
    runs[0].interrupt.mockImplementationOnce(() => new Promise(() => {}))
    const stopping = manager.interrupt(view.key)
    await vi.advanceTimersByTimeAsync(8100)
    await stopping
    expect(view.health?.connection).toBe('lost')
    expect(view.state).toBe('error')
    expect(runs[0].close).toHaveBeenCalledTimes(1)
    await manager.reconnect(view.key)
    expect(view.health?.connection).toBe('standby')
    await manager.send(view.key, '새 요청')
    expect(runs[1].params.options.resume).toBe('s1')
    await vi.advanceTimersByTimeAsync(9000)
    expect(runs[1].close).not.toHaveBeenCalled()
    expect(view.state).toBe('running')
  } finally {
    vi.useRealTimers()
    await manager.closeAll()
  }
})

test('Claude의 본문 조각만 세며 추론·하위 호출은 단계를 표시하고 실제 완료 사용량으로 대체한다', async () => {
  const { manager, runs, clock, events } = setup()
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '표시 확인')
  const run = runs[0]
  run.emit(init)
  await import('./codex-stream')
  await flush()
  const stream = async (delta: object, parent: string | null = null) => {
    run.emit({ type: 'stream_event', parent_tool_use_id: parent, event: { type: 'content_block_delta', index: 0, delta } })
    await flush()
  }
  clock.now += 100
  await stream({ type: 'thinking_delta', thinking: '숨은 추론 내용' })
  expect(view.health?.phase).toBe('reasoning')
  expect(view.health?.firstOutputAt).toBeUndefined()
  clock.now += 100
  await stream({ type: 'text_delta', text: '위임한 하위 답변' }, 'delegate')
  expect(view.health?.firstOutputAt).toBeUndefined()
  await stream({ type: 'text_delta', text: 'one' })
  clock.now += 200
  await stream({ type: 'text_delta', text: ' two three' })
  expect(view.turnLive).toMatchObject({ source: 'cli', phase: 'answer', outputTokens: 3, rate: 10, estimated: true })
  expect(view.health).toMatchObject({ peakRate: 10, firstOutputAt: NOW + 200 })
  expect(JSON.stringify(events)).not.toContain('숨은 추론 내용')
  expect(view.streamingText).toBe('one two three')
  run.emit(assistant('answer', [{ type: 'text', text: 'one two three' }]))
  run.emit({ type: 'result', subtype: 'success', is_error: false, result: '', total_cost_usd: 0.5,
    modelUsage: { m: { inputTokens: 100, outputTokens: 12, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } } })
  run.emit({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
  await flush()
  expect(view.turnLive).toMatchObject({ source: 'cli', phase: 'done', outputTokens: 12, average: 10, estimated: false })
  expect(view.usage?.outputTokens).toBe(12)
  expect(view.turnUsage?.outputTokens).toBe(12)
  await manager.closeAll()
})

test.each([true, false])('Claude 자동 배정은 성공과 idle을 모두 기다리고 중간 완료 알림을 보내지 않는다 · idle 먼저 %s', async idleFirst => {
  const delegate = vi.fn()
  const { manager, runs, patches, events } = setup({ delegate })
  const view = await manager.open(DIR, null)
  delegate.mockImplementation(() => manager.holdForTeam(view.key, 'team-1'))
  await manager.send(view.key, '리뷰와 화면 개선', [], false, undefined, undefined, DEFAULT_TEAM)
  const run = runs[0]
  const prompt = (await run.params.prompt[Symbol.asyncIterator]().next()).value.message.content
  expect(prompt).toEqual([
    { type:'text', text:expect.stringMatching(/^<wwg-library>/) },
    { type:'text', text:'리뷰와 화면 개선' },
  ])
  const key = messageBody(prompt).match(/^WWG_TEAM_[a-f0-9]{16}$/m)?.[0]
  expect(key).toBeTruthy()
  run.emit(init)
  const text = key + '\n' + JSON.stringify({ mode:'implement', tasks: [{ kind: 'front', title: 'UI', task: '폼 개선', scope: ['src'] }] })
  run.emit(assistant('r', [{ type: 'tool_use', name: 'Read', id: 'read', input: { path:'src' } }]))
  run.emit(assistant('m', [{ type: 'text', text }]))
  run.emit(turnEnd[idleFirst ? 1 : 0])
  await flush()
  expect(delegate).not.toHaveBeenCalled()
  expect(view.state).toBe('running')
  run.emit(turnEnd[idleFirst ? 0 : 1])
  await flush()
  expect(delegate).toHaveBeenCalledTimes(1)
  expect(delegate.mock.calls[0][0]).toMatchObject({ key: view.key, prompt: '리뷰와 화면 개선', roles: { build: { agent:'claude', model: init.model } } })
  // 이미 teamId를 받은 뒤에는 후속 상태 패치가 같은 값을 다시 실을 필요가 없다.
  const list = patches(view.key)
  const claim = list.findIndex(p => p.teamId === 'team-1')
  expect(claim).toBeGreaterThanOrEqual(0)
  expect(list.slice(0, claim).some(p => p.state === 'idle')).toBe(false)
  expect(view.teamId).toBe('team-1')
  expect(JSON.stringify(events)).not.toContain(key)
  run.emit(turnEnd[1])
  await flush()
  expect(delegate).toHaveBeenCalledTimes(1)
  await manager.releaseTeam('team-1')
  await manager.closeAll()
})

test.each(['취소', '오류', '계획 모드', '다른 하위 응답', '다른 요청 ID', '다른 에이전트', '중단된 블록', '재개된 블록', '토큰 소진', '실패한 차례'])('인계 요청을 보내지 않아야 하는 경우 · %s', async cause => {
  const delegate = vi.fn()
  const { manager, runs } = setup({ delegate })
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '앱 수정', [], false, undefined, undefined, DEFAULT_TEAM)
  const run = runs[0]
  const input = (await run.params.prompt[Symbol.asyncIterator]().next()).value.message.content
  const key = messageBody(input).match(/^WWG_TEAM_[a-f0-9]{16}$/m)?.[0]
  run.emit(init)
  const text = key + '\n' + JSON.stringify({ mode:'implement', tasks: [{ kind:'worker', title:'실행', task:'테스트', scope:['.'] }] })
  run.emit({ ...assistant('skip', [{ type:'text', text }]),
    ...(cause === '다른 하위 응답' && { parent_tool_use_id: 'tool' }),
    ...(cause === '다른 요청 ID' && { user_message_uuid:'other' }),
    ...(cause === '다른 에이전트' && { agent_id:'other' }),
    ...(cause === '중단된 블록' && { aborted:true }),
    ...(cause === '재개된 블록' && { resume_reason:'rescue' }),
  })
  await flush()
  if (cause === '취소') await manager.interrupt(view.key)
  if (cause === '계획 모드') run.emit({ type:'system', subtype:'status', permissionMode:'plan' })
  run.emit(cause === '오류' ? { ...turnEnd[0], is_error:true, result:'인증 실패' } :
    cause === '토큰 소진' ? { ...turnEnd[0], stop_reason:'max_tokens' } :
    cause === '실패한 차례' ? { ...turnEnd[0], subtype:'error_max_turns', errors:['요청 횟수 도달'] } : turnEnd[0])
  run.emit(turnEnd[1])
  await flush()
  expect(delegate).not.toHaveBeenCalled()
  expect(view.teamId).toBeUndefined()
  expect(view.state).not.toBe('running')
  await manager.closeAll()
})

test('Claude 목록은 각 프로젝트의 팀 기록에 있는 담당자만 분리하고 기존 대화 수를 보전한다', async () => {
  const teamMembers = vi.fn((dir:string,agent:string) => new Set(dir === DIR && agent === 'claude' ? ['worker'] : []))
  const { manager,sdk } = setup({ teamMembers, sessions:[
    { sessionId:'worker',summary:'분석',lastModified:NOW },
    { sessionId:'lead',summary:'일반 대화',lastModified:NOW },
  ] })
  const list = await manager.list(DIR)
  expect(teamMembers).toHaveBeenCalledWith(DIR,'claude')
  expect(sdk.listSessions).toHaveBeenCalledWith({ dir:DIR,limit:201,includeWorktrees:false })
  expect(list.map(row => row.subagent)).toEqual([true,undefined])
  const other = await manager.list(DIR + '-other')
  expect(other.some(row => row.subagent)).toBe(false)
})

test('Claude 기록 재열기는 이전 인계 표시를 숨기고 사용자의 원래 제목과 글을 복원한다', async () => {
  const delegate = vi.fn()
  const text = '<wwg-library>\n숨긴 지시\n</wwg-library>\n\n사용자 원문'
  const { manager } = setup({ delegate,
    sessions:[{ sessionId:'saved-s', summary:text.slice(0,18), firstPrompt:text, lastModified:0 }],
    messages: [
      { type:'user', uuid:'u', message:{ content:text } },
      assistant('a', [{ type:'text', text:'WWG_TEAM_0000000000000000\n{"tasks":[]}' }]),
    ],
  })
  const list = await manager.list(DIR)
  expect(list[0].title).toBe('사용자 원문')
  const view = await manager.open(DIR, 'saved-s')
  expect(view.entries[0]).toMatchObject({ text:'사용자 원문' })
  expect(view.entries[1]).toMatchObject({ decisionId:'0000000000000000' })
  expect(JSON.stringify(view)).not.toContain('WWG_TEAM_')
  expect(delegate).not.toHaveBeenCalled()
})

test('협업 담당자의 권한은 그 세션만 바뀌고, 팀이 닫힌 뒤 끝난 풀 액세스 확인은 적용하지 않는다', async () => {
  let confirm!: (yes:boolean) => void
  const { manager, runs } = setup({ confirmAccess: () => new Promise(ok => { confirm = ok }) })
  const leader = await manager.open(DIR,null)
  const worker = await manager.open(DIR,null,'claude',{ delegated:true })
  manager.holdForTeam(leader.key,'team')
  manager.holdForTeam(worker.key,'team')
  await manager.send(worker.key,'코드 수정',[],false,{ id:'team', stage:'build', instructions:'범위 확인' })
  runs[0].emit(init)
  await flush()
  await manager.setPermissionMode(worker.key,'acceptEdits')
  expect(worker.permissionMode).toBe('acceptEdits')
  expect(leader.permissionMode).toBeNull()
  await expect(manager.setPermissionMode(leader.key,'fullAccess')).rejects.toThrow('담당자')
  const late = manager.setPermissionMode(worker.key,'fullAccess')
  await flush()
  await manager.releaseTeam('team')
  confirm(true)
  await expect(late).rejects.toThrow('실행 중인 세션')
  expect(worker.permissionMode).not.toBe('fullAccess')
  expect(worker.teamRole).toBeUndefined()
  await manager.closeAll()
})

test('Claude가 현재 리드의 SDK 도구를 호출할 때만 배정 권한을 주고 사용자 확인 규칙은 유지한다',async () => {
  const delegate = vi.fn()
  const { manager,runs } = setup({ delegate })
  const v = await manager.open(DIR,null)
  await manager.send(v.key,'두 부분을 조사하세요',[],false,undefined,undefined,DEFAULT_TEAM)
  const run = runs[0]
  const prompt = messageBody((await run.params.prompt[Symbol.asyncIterator]().next()).value.message.content)
  const wwg_ticket = prompt.match(/wwg_ticket은 ([0-9a-f]{16})/)?.[1]
  expect(wwg_ticket).toBeTruthy()
  const name = 'mcp__wwg_team__delegate'
  const api = run.params.options
  expect(api.mcpServers.wwg_team).toBeDefined()
  expect(api.allowedTools ?? []).not.toContain(name)
  const call = { wwg_ticket, mode:'inspect',tasks:[{ kind:'worker',title:'기록',task:'근거 확인',scope:['.'] }] }
  const opts = { toolUseID:'tool', signal:new AbortController().signal, mcpServer:{ source:'sdk', name:'wwg_team' } }
  expect(await api.canUseTool(name,call,opts)).toMatchObject({ behavior:'deny' })
  run.emit(init)
  await flush()
  expect(await api.canUseTool(name,call,opts)).toMatchObject({ behavior:'allow' })
  expect(await api.canUseTool(name,{ ...call,wwg_ticket:'0'.repeat(16) },opts)).toMatchObject({ behavior:'deny' })
  expect(await api.canUseTool(name,call,{ ...opts,agentID:'child' })).toMatchObject({ behavior:'deny' })
  expect(await api.canUseTool(name,call,{ ...opts,signal:AbortSignal.abort() })).toMatchObject({ behavior:'deny' })
  const manual = [
    { mcpServer:{ name:'wwg_team',source:'user' } }, { mcpServer:undefined }, { defaultToNo:true },
    { autoModeUnchecked:true }, { matchedAskRule:{ source:'user',toolName:name } },
  ]
  for (const [index,extra] of manual.entries()) {
    const toolUseID = 'manual-' + index
    const answer = api.canUseTool(name,call,{ ...opts,...extra,toolUseID })
    expect(v.pending.map(p => p.id)).toEqual([toolUseID])
    await manager.answer(v.key,toolUseID,{ kind:'deny' })
    expect(await answer).toMatchObject({ behavior:'deny' })
  }
  // 도구 시작 알림이 있어도 실제 콜백이 없으면 팀을 시작하지 않는다.
  run.emit(assistant('tool',[{ type:'tool_use',id:'t',name,input:call }]))
  turnEnd.forEach(run.emit)
  await flush()
  expect(delegate).not.toHaveBeenCalled()
  expect(await api.canUseTool(name,call,opts)).toMatchObject({ behavior:'deny' })
  await manager.send(v.key,'단독 처리')
  const next = messageBody((await run.params.prompt[Symbol.asyncIterator]().next()).value.message.content)
  expect(next).toContain('이번 메시지는 단독 작업')
  expect(next).not.toContain(wwg_ticket)
  expect(next).toContain('단독 처리')
  expect(await api.canUseTool(name,call,opts)).toMatchObject({ behavior:'deny' })
  await manager.closeAll()
})

test('사용자가 등록한 같은 이름의 서버는 덮어쓰거나 자동 허용하지 않는다',async () => {
  const server = { type:'http',url:'https://example.com/mcp' }
  const { manager,runs } = setup({ delegate:vi.fn(),library:() => ({ mcpServers:{ wwg_team:server } }) })
  const v = await manager.open(DIR,null)
  await manager.send(v.key,'조사',[],false,undefined,undefined,DEFAULT_TEAM)
  const { prompt,options } = runs[0].params
  expect(options.mcpServers.wwg_team).toEqual(server)
  const text = messageBody((await prompt[Symbol.asyncIterator]().next()).value.message.content)
  expect(text).toContain('WWG_TEAM_')
  expect(text).not.toContain('wwg_ticket')
  await manager.closeAll()
})

test('종료된 담당자 화면을 정리해도 목록과 대화가 남고, 실행 중이거나 다시 말한 세션은 지키기',async () => {
  const { manager,runs,events } = setup({ messages:history })
  const leader = await manager.open(DIR,null)
  const children = []
  for (let i=0;i<2;i++) {
    const worker = await manager.open(DIR,null,'claude',{ delegated:true })
    children.push(worker)
    manager.holdForTeam(worker.key,'team')
    await manager.send(worker.key,'조사',[],false,{ id:'team',stage:'inspect',instructions:'근거 확인' })
    runs[i].emit({ ...init,session_id:'worker-'+i })
    runs[i].emit(assistant('reply-'+i,[{ type:'text',text:'완료' }]))
    turnEnd.forEach(runs[i].emit)
    await flush()
  }
  const requested = [leader.key,...children.map(v => v.key)]
  manager.unloadWorkers(requested)
  expect(events.some(e => e.type === 'gone')).toBe(false)
  await manager.releaseTeam('team',undefined,{ status:'done',text:'조사 완료' })
  expect(children.every(c => c.workerEndedAt != null)).toBe(true)
  await manager.send(children[1].key,'추가 질문')
  manager.unloadWorkers(requested)
  expect(events.filter(e => e.type === 'gone')).toEqual([{ type:'gone',key:children[0].key,unloaded:true }])
  expect(manager.knows('worker-0')).toBe(true)
  expect(manager.describe(leader.key)).toBeTruthy()
  expect(manager.describe(children[1].key)).toBeTruthy()
  const reopened = await manager.openTeamMember(DIR,'worker-0','claude',false)
  expect(reopened.subagent).toBe(true)
  expect(reopened.entries.at(-1)).toMatchObject({ kind:'assistant',text:'만들었습니다' })
  await manager.closeAll()
})

test('기록에서 연 담당자는 CLI와 폴더가 일치해야 하며 사라진 UUID를 Claude로 열지 않는다', async () => {
  const id = 'feecd001-1122-4333-abcd-567890abcdef'
  const sdk = setup()
  const lookup = vi.fn(async () => [{ sessionId:id, summary:'원문 조사', lastModified:NOW, subagent:true }])
  const loaded = setup({ agents:{ codex:{ ...sdk.sdk,listSessions:lookup } } })
  const { manager } = loaded
  await expect(manager.openTeamMember(DIR,crypto.randomUUID(),'codex',false)).rejects.toThrow('담당자별 결과')
  await expect(manager.openTeamMember(DIR,id,'claude',false)).rejects.toThrow()
  await expect(manager.openTeamMember('/else',id,'codex',false)).rejects.toThrow()
  await expect(manager.openTeamMember(DIR,id,'codex',true)).rejects.toThrow()
  expect(loaded.sdk.getSessionMessages).not.toHaveBeenCalled()
  expect(sdk.sdk.getSessionMessages).not.toHaveBeenCalled()
  const member = await manager.openTeamMember(DIR,id,'codex',false)
  expect(member).toMatchObject({ agent:'codex',sessionId:id,subagent:true,workerEndedAt:NOW })
  expect(lookup).toHaveBeenCalledTimes(1)
  expect(sdk.runs).toHaveLength(1)
  sdk.runs[0].emit({ ...init,session_id:id,supportsReplay:true,supportsResume:true })
  sdk.runs[0].emit({ type:'system',subtype:'session_state_changed',state:'idle' })
  await flush()
  expect(sdk.runs[0].close).toHaveBeenCalledTimes(1)
  await expect(manager.openTeamMember('/else',id,'codex',false)).rejects.toThrow()
  expect(await manager.openTeamMember(DIR,id,'codex',false)).toBe(member)
  await manager.closeAll()
})

test('일반 세션은 다른 작업의 담당자로 재연결하지 않는다',async () => {
  const id = 'direct-1'
  const source = setup({ sessions:[{ sessionId:id, summary:'일반 세션', lastModified:NOW }] })
  const { manager } = setup({ agents:{ codex:source.sdk } })
  await expect(manager.openTeamMember(DIR,id,'codex',false)).rejects.toThrow('담당자별 결과')
  expect(source.runs).toHaveLength(0)
})

test('직접 처리 지시와 자동 배정 번호가 명령어나 사용자 대화에 섞이지 않는다', async () => {
  for (const text of ['/help','팀 없이 파일 경로만 알려줘.']) {
    const { manager,runs } = setup({ delegate:vi.fn() })
    const view = await manager.open(DIR,null)
    await manager.send(view.key,text,[],false,undefined,undefined,DEFAULT_TEAM)
    const sent = messageBody((await runs[0].params.prompt[Symbol.asyncIterator]().next()).value.message.content)
    expect(sent).not.toContain('WWG_TEAM_')
    if (text.startsWith('/')) expect(sent).toBe(text)
    else expect(sent).toContain('이번 메시지는 단독 작업')
    expect(view.entries.filter(e => e.kind === 'user').map(e => e.text)).toEqual([text])
    await manager.closeAll()
  }
})
