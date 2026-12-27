import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test, vi } from 'vitest'
import type { GitInfo } from '../shared/types'
import { AGENT_PRESETS, createSessionIndex, type AgentDef } from './agents'
import type { Reviewer } from './approval'
import type { AskResult } from './permissions'
import { SessionManager, type Sdk } from './sessions'
import { createQueue } from './queue'
import { createLimiter, runSubagent, subagentOptions, subagentTool, type Ask } from './subagent'

const FAKE_AGY = fileURLToPath(new URL('./fixtures/fake-agy.mjs', import.meta.url))
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

type Setup = { activity?: (id: symbol, working: boolean) => void; model?: string; command?: string; auth?: 'missing'; verdict?: 'allow' | 'ask'; answer?: 'allow' | 'deny' }

async function delegate({ activity, model, command, auth, verdict = 'allow', answer = 'allow' }: Setup = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'wwg-sub-'))
  dirs.push(dir)
  const def: AgentDef = { ...(AGENT_PRESETS.find((a) => a.id === 'antigravity') as AgentDef), command: process.execPath, args: [FAKE_AGY] }
  const reviewed: string[] = []
  const review: Reviewer = async (req) => {
    reviewed.push(req)
    return { decision: verdict, reason: verdict === 'allow' ? '프로젝트 의존성 설치' : '전역 설치' }
  }
  const asked: Array<{ name: string; input: Record<string, unknown> }> = []
  const ask: Ask = async (name, input) => {
    asked.push({ name, input })
    return (answer === 'allow' ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: '거절' }) as AskResult
  }
  const env = Object.fromEntries(Object.entries({ ...process.env, ...(command ? { FAKE_AGY_COMMAND: command } : {}), ...(auth ? { FAKE_AGY_AUTH: auth } : {}) }).filter((e): e is [string, string] => e[1] !== undefined))
  const index = createSessionIndex(join(dir, 'agent-sessions.json'))
  const t = subagentTool({ def, activity, index, cwd: dir, env, review, ask, model, role: '코드 검토', limit: createLimiter(3) })
  const result = await t.handler({ task: '테스트를 돌려줘' }, {})
  const text = result.content.map((c) => (c.type === 'text' ? c.text : '')).join('')
  return { result, text, asked, reviewed, index, dir, description: t.description }
}

test('하위 에이전트: 읽기·검사 명령은 규칙으로 자동 허용하고 답과 기록을 돌려준다', async () => {
  const { result, text, asked, reviewed, index, dir } = await delegate()
  expect(result.isError).toBeUndefined()
  expect(asked).toEqual([])
  expect(reviewed).toEqual([])
  expect(text).toContain('실행하겠습니다.')
  expect(text).toContain('[WWG] Antigravity 세션 agy-1 · 자동 허용 1건, AI 검토 후 허용 0건, 사용자 확인 0건')
  expect(text).toContain('- npm test: 자동 허용: 읽기·검사 명령')
  // 같은 CLI의 직접 실행과 구분할 수 있도록 위임 여부를 남긴다
  expect(index.list('antigravity', dir)).toMatchObject([{ sessionId: 'agy-1', title: '테스트를 돌려줘', subagent: true }])
})

test('하위 에이전트: 규칙에 없는 명령은 AI가 검토해 허용한다', async () => {
  const { text, asked, reviewed } = await delegate({ command: 'npm install lodash' })
  expect(asked).toEqual([])
  expect(reviewed).toHaveLength(1)
  expect(text).toContain('AI 검토 후 허용 1건')
  expect(text).toContain('- npm install lodash: AI 검토 후 허용: 프로젝트 의존성 설치')
})

test('하위 에이전트: AI가 문제 있다고 보면 부른 세션의 카드로 이유와 함께 묻는다', async () => {
  const { text, asked } = await delegate({ command: 'npm install -g something', verdict: 'ask', answer: 'deny' })
  expect(asked).toEqual([{ name: 'Antigravity · Bash', input: { command: 'npm install -g something', 'WWG 검토': 'AI 검토: 전역 설치' } }])
  expect(text).toContain('사용자 확인 1건')
  expect(text).toContain('- Antigravity · Bash: 사용자가 거절')
})

test('하위 에이전트: 물어볼 기준(git push)은 AI 검토 없이 바로 묻는다', async () => {
  const { asked, reviewed } = await delegate({ command: 'git push origin main' })
  expect(reviewed).toEqual([])
  expect(asked).toEqual([{ name: 'Antigravity · Bash', input: { command: 'git push origin main', 'WWG 검토': '물어볼 기준: git push' } }])
})

test('하위 에이전트: 로그인이 안 되어 있으면 오류로 돌려준다', async () => {
  const { result, text } = await delegate({ auth: 'missing' })
  expect(result.isError).toBe(true)
  expect(text).toContain('로그인이 필요합니다 (Authentication required)')
})

test('세션 관리: Claude 세션에만 하위 에이전트 도구를 붙이고, 그 요청은 이 세션의 권한 카드가 된다', async () => {
  const NO_GIT: GitInfo = { isRepo: false, branch: null, changes: [] }
  const optionsSeen: Array<Record<string, unknown>> = []
  const fakeRun = () => {
    let stop = () => {}
    const closed = new Promise<void>((r) => (stop = r))
    return {
      interrupt: vi.fn(),
      setModel: vi.fn(),
      setPermissionMode: vi.fn(),
      supportedModels: vi.fn(async () => []),
      getContextUsage: vi.fn(async () => ({ percentage: 0 })),
      close: vi.fn(() => stop()),
      async *[Symbol.asyncIterator]() {
        await closed
      },
    }
  }
  const sdk = (): Sdk => ({
    query: (p) => {
      optionsSeen.push(p.options as never)
      return fakeRun() as never
    },
    listSessions: async () => [],
    getSessionMessages: async () => [],
  })
  let ask: ((n: string, i: Record<string, unknown>, o: { signal: AbortSignal; toolUseID: string }) => Promise<AskResult>) | null = null
  const hook = vi.fn((ctx: { dir: string; env: Record<string, string>; ask: NonNullable<typeof ask> }) => {
    ask = ctx.ask
    return { append: '위임 지침', mcpServers: { antigravity: { type: 'stdio' as const, command: 'x' } } }
  })
  const manager = new SessionManager({ sdk: sdk(), agents: { antigravity: sdk() }, env: { PATH: '/bin' }, emit: () => {}, readGit: async () => NO_GIT, subagents: hook,
    library: (agent) => agent === 'claude' ? { append: '스킬 목록', mcpServers: { wwg: { type: 'stdio', command: 'lib' } }, allowedTools: ['mcp__wwg__load_skill'] } : {},
  })
  const view = await manager.open('/tmp/w', null)
  await manager.send(view.key, '안녕')
  expect(hook).toHaveBeenCalledTimes(1)
  expect(hook.mock.calls[0][0]).toMatchObject({ dir: '/tmp/w', env: { PATH: '/bin' } })
  expect(optionsSeen[0].systemPrompt).toMatchObject({ append: '스킬 목록\n\n위임 지침' })
  expect(optionsSeen[0].allowedTools).toEqual(['mcp__wwg__load_skill'])
  expect(optionsSeen[0].mcpServers).toEqual({ wwg: { type: 'stdio', command: 'lib' }, antigravity: { type: 'stdio', command: 'x' } })
  // 하위 에이전트가 물으면 부른 세션에 권한 카드가 뜨고, 답하면 풀린다
  const answer = ask!('Antigravity · Bash', { command: 'git push' }, { signal: new AbortController().signal, toolUseID: 'antigravity:1' })
  await vi.waitFor(() => expect(view.pending).toMatchObject([{ id: 'antigravity:1', kind: 'permission', toolName: 'Antigravity · Bash' }]))
  expect(view.state).toBe('requires_action')
  manager.answer(view.key, 'antigravity:1', { kind: 'allow' })
  expect(await answer).toEqual({ behavior: 'allow', updatedInput: { command: 'git push' } })

  const other = await manager.open('/tmp/w', null, 'antigravity')
  await manager.send(other.key, '안녕')
  expect(hook).toHaveBeenCalledTimes(1)
  expect(optionsSeen[1].mcpServers).toBeUndefined()
  expect(optionsSeen[1].systemPrompt).not.toHaveProperty('append')
  await manager.closeAll()
})

test.each(['shutdown','interrupt'])('부모 실행을 끝내면 SDK 신호 없이도 위임 중인 CLI와 대기 작업을 취소한다 · %s', async how => {
  const dir = mkdtempSync(join(tmpdir(), 'wwg-delegate-'))
  dirs.push(dir)
  const messages = createQueue<unknown>()
  const sdk = { query:() => ({
    ...messages.iterable, interrupt:vi.fn(), close:messages.end, getContextUsage:async () => ({}),
  }) }
  const finish = vi.fn(), beginDelegate = vi.fn(() => finish)
  const def = { id:'fake', name:'테스트', command:process.execPath,
    args:[fileURLToPath(new URL('./fixtures/fake-acp.mjs', import.meta.url)), '', 'lifecycle'] }
  let tool!: ReturnType<typeof subagentTool>
  const manager = new SessionManager({
    sdk:sdk as unknown as Sdk, env:{}, emit:vi.fn(),
    readGit:async () => ({ isRepo:false, branch:null, changes:[] }),
    subagents:ctx => {
      tool = subagentTool({ ...ctx, def, cwd:dir, env:{}, index:createSessionIndex(join(dir,'index.json')),
        beginDelegate, review:vi.fn(), limit:createLimiter(1) })
      return {}
    },
  })
  const view = await manager.open(dir,null)
  await manager.send(view.key,'위임')
  const cleanup = new AbortController()
  const call = (task:string) => tool.handler({ task }, { signal:cleanup.signal })
  const results = Promise.allSettled([call('생각 중'),call('대기')])
  try {
    await vi.waitFor(() => expect(view.subagents?.[0]?.state).toBe('running'))
    if (how === 'interrupt') await manager.interrupt(view.key)
    else await manager.closeAll()
    await vi.waitFor(() => expect(finish).toHaveBeenCalledOnce())
    expect(beginDelegate).toHaveBeenCalledOnce()
    const canceled = await results
    expect(canceled[0]).toMatchObject({ status:'fulfilled', value:{ isError:true } })
    expect(canceled[1]).toMatchObject({ status:'fulfilled', value:{ isError:true } })
    if (how === 'interrupt') {
      messages.push({ type:'result', subtype:'success', is_error:false })
      messages.push({ type:'system', subtype:'session_state_changed', state:'idle' })
      await vi.waitFor(() => expect(view.state).toBe('idle'))
      await manager.send(view.key,'재개')
      expect(JSON.stringify(await call('새 작업'))).toContain('새 작업')
      expect(beginDelegate).toHaveBeenCalledTimes(2)
    } else {
      expect(await call('늦은 호출')).toMatchObject({ isError:true })
      expect(beginDelegate).toHaveBeenCalledOnce()
    }
  } finally {
    cleanup.abort()
    await results
    await manager.closeAll()
  }
})

test('위임 초기화나 결과가 중복되어도 한 번만 요청하고 첫 결과에서 닫는다', async () => {
  const onSession = vi.fn(), close = vi.fn()
  let sent!: AsyncIterable<{ message:{ content:string } }>
  const sdk = { query: ({ prompt }: { prompt: typeof sent }) => {
    sent = prompt
    return { close, async *[Symbol.asyncIterator]() {
      for (let i=0; i<2; i++) yield { type:'system', subtype:'init', session_id:'one' }
      yield { type:'assistant', message:{ content:[{ type:'text',text:'처리함' }] } }
      yield { type:'result', subtype:'success', is_error:false }
      yield { type:'result', subtype:'error_during_execution', is_error:true, errors:['늦은 오류'] }
    } }
  } }
  const result = await runSubagent({ sdk:sdk as unknown as Sdk, task:'위임 작업', cwd:'/', env:{}, ask:vi.fn(), name:'하위', onSession })
  expect(onSession).toHaveBeenCalledOnce()
  const messages = []
  for await (const message of sent) messages.push(message.message.content)
  expect(messages).toEqual(['위임 작업'])
  expect(result).toMatchObject({ error:null, text:'처리함' })
  expect(close).toHaveBeenCalledOnce()
})

test('위임 전과 다른 세션의 결과는 버리고 현재 위임의 정상 답만 돌려준다', async () => {
  const sdk = { query: () => ({ close:vi.fn(), async *[Symbol.asyncIterator]() {
    yield { type:'assistant', message:{ content:[{ type:'text', text:'이전 대화' }] } }
    yield { type:'result', subtype:'success', result:'위임 전 결과' }
    yield { type:'system', subtype:'init', session_id:'child' }
    yield { type:'assistant', session_id:'other', message:{ content:[{ type:'text', text:'다른 대화' }] } }
    yield { type:'result', session_id:'other', subtype:'error_during_execution', is_error:true }
    yield { type:'assistant', session_id:'child', message:{ content:[null,{ type:'text', text:'확인 완료' }] } }
    yield { type:'result', session_id:'child', subtype:'success', is_error:false, result:'확인 완료' }
  } }) }
  const result = await runSubagent({ sdk:sdk as unknown as Sdk, task:'검토', cwd:'/', env:{}, ask:vi.fn(), name:'하위' })
  expect(result).toMatchObject({ sessionId:'child', text:'확인 완료', error:null })
})

test('위임이 결과 없이 끊기면 부분 답변을 남기고 오류로 알린다', async () => {
  const close = vi.fn()
  const sdk = { query: () => ({ close, async *[Symbol.asyncIterator]() {
    yield { type:'system', subtype:'init', session_id:'partial' }
    yield { type:'assistant', message:{ content:[{ type:'text', text:'작성 중' }] } }
  } }) }
  const result = await runSubagent({ sdk:sdk as unknown as Sdk, task:'검토', cwd:'/', env:{}, ask:vi.fn(), name:'하위' })
  expect(result.text).toBe('작성 중')
  expect(result.error).toContain('종료')
  expect(close).toHaveBeenCalledOnce()
})

test('모델을 선택하는 중 취소된 위임은 요청을 전송하지 않고, 사전 취소 시 CLI도 띄우지 않는다', async () => {
  const ctl = new AbortController(), close = vi.fn()
  let sent!: AsyncIterable<unknown>
  const query = vi.fn(({ prompt }: { prompt:typeof sent }) => {
    sent = prompt
    return { close, setModel:async () => ctl.abort(), async *[Symbol.asyncIterator]() {
      yield { type:'system', subtype:'init', session_id:'test' }
      yield { type:'result' }
    } }
  })
  const options = { sdk:{ query } as unknown as Sdk, task:'검토', cwd:'/', env:{}, ask:vi.fn(), name:'하위', model:'m', signal:ctl.signal }
  expect((await runSubagent(options)).error).toContain('취소')
  expect(close).toHaveBeenCalledOnce()
  expect((await sent[Symbol.asyncIterator]().next()).done).toBe(true)
  expect((await runSubagent(options)).error).toContain('취소')
  expect(query).toHaveBeenCalledOnce()
})

test('위임의 오류와 모델 변경 경고에서는 인증값을 지운다', async () => {
  const sdk = { query: () => ({ close:vi.fn(), setModel:async () => { throw new Error('Bearer private-value-1') },
    async *[Symbol.asyncIterator]() {
      yield { type:'system', subtype:'init', session_id:'error' }
      yield { type:'result', subtype:'success', is_error:true, result:'토큰 만료 API_KEY=private-value-2' }
    } }) }
  const result = await runSubagent({ sdk:sdk as unknown as Sdk, task:'검토', cwd:'/', env:{}, ask:vi.fn(), name:'하위', model:'m' })
  expect(result.error).toContain('토큰 만료')
  expect(result.modelWarning).toContain('기본 모델')
  expect(JSON.stringify(result)).not.toContain('private-value')
})

test('하위 에이전트: 답을 받으면 그 세션의 프로세스를 닫는다', async () => {
  const close = vi.fn()
  const sdk = { query: () => ({ close, async *[Symbol.asyncIterator]() { yield { type: 'system', subtype: 'init', session_id: 'x1' }; yield { type: 'assistant', message: { content: [{ type: 'text', text: '끝' }] } }; yield { type: 'result' } } }) }
  const result = await runSubagent({ sdk: sdk as unknown as Sdk, task: '해줘', cwd: '/', env: {}, ask: async () => ({ behavior: 'deny', message: '' }) as AskResult, name: '하위' })
  expect(result).toEqual({ text: '끝', sessionId: 'x1', error: null })
  expect(close).toHaveBeenCalled()
})

const deps = { index: createSessionIndex('/unused'), cwd: '/', env: {}, review: vi.fn(), ask: vi.fn() }
const settings = { mode: 'request', limit: 3, agents: {} } as const
const codex = { enabled: true, role: '넓게 찾아 읽기', model: '' }

test('맡기는 정도와 CLI별 기본값·선택에 맞춰 도구를 붙인다', () => {
  const defaults = subagentOptions(AGENT_PRESETS, settings, deps)
  expect(Object.keys(defaults.mcpServers!)).toEqual(['antigravity'])
  expect(defaults.append).toBeUndefined()
  const custom = { ...AGENT_PRESETS[0], id: 'constructor', name: '추가 CLI', subagent: true }
  expect(Object.keys(subagentOptions([custom], settings, deps).mcpServers!)).toEqual(['constructor'])
  const agents = { codex, antigravity: { ...codex, enabled: false }, unknown: codex }
  expect(subagentOptions(AGENT_PRESETS, { ...settings, agents, mode: 'off' }, deps)).toEqual({})
  const chosen = subagentOptions(AGENT_PRESETS, { ...settings, agents }, deps)
  expect(Object.keys(chosen.mcpServers!)).toEqual(['codex'])
  expect(chosen.append).toBeUndefined()
  expect(subagentOptions(AGENT_PRESETS, { ...settings, mode: 'active', agents: { antigravity: agents.antigravity } }, deps)).toEqual({})
})

test('적극적으로 맡길 때만 켜진 CLI 이름과 맡길 일, 병렬 처리와 직접 확인 지침을 붙인다', () => {
  const agents = { codex, antigravity: { role: '', model: '' }, muse: { ...codex, enabled: false, role: '제외할 일' } }
  const { append } = subagentOptions(AGENT_PRESETS, { ...settings, agents, mode: 'active' }, deps)
  for (const word of ['Codex', '넓게 찾아 읽기', 'Antigravity', '독립', '한꺼번에', '직접 확인', '한 줄', '파일 하나']) expect(append).toContain(word)
  expect(append).toContain('wwg_ticket')
  expect(append).toContain('중복 배정하지 마세요')
  expect(append).toContain('단독 처리')
  expect(append).not.toMatch(/Muse Code|제외할 일/)
})

test('한 세션에서만 동시 실행 수를 제한하고 실패해도 기다리던 순서대로 실행한다', async () => {
  const limit = createLimiter(2)
  const order: number[] = []
  let finish!: () => void
  const wait = new Promise<void>((resolve) => { finish = resolve })
  const first = limit(async () => { order.push(1); await wait; throw new Error('실패') })
  const second = limit(async () => { order.push(2); await wait })
  const third = limit(async () => order.push(3))
  const fourth = limit(async () => order.push(4))
  await createLimiter(2)(async () => order.push(5))
  expect(order).toEqual([1, 2, 5])
  finish()
  await expect(first).rejects.toThrow('실패')
  await Promise.all([second, third, fourth])
  expect(order).toEqual([1, 2, 5, 3, 4])
})

test('대기 중 취소한 실행은 시작하지 않고 다음 실행에 자리를 넘긴다', async () => {
  const limit = createLimiter(1)
  let finish!: () => void
  const first = limit(() => new Promise<void>((resolve) => { finish = resolve }))
  const controller = new AbortController()
  const skipped = vi.fn(async () => {})
  const pending = limit(skipped, controller.signal)
  const next = limit(async () => '끝')
  controller.abort()
  await expect(pending).rejects.toThrow()
  finish()
  await first
  expect(await next).toBe('끝')
  expect(skipped).not.toHaveBeenCalled()
})

test('도구 설명에 맡길 일을 넣고 모델 선택을 지원하지 않으면 까닭을 알리고 기본 모델로 계속한다', async () => {
  const { description, text, result } = await delegate({ model: 'a/one' })
  expect(description).toContain('코드 검토')
  expect(result.isError).toBeUndefined()
  for (const word of ['a/one', '설정에서', '기본 모델', '실행하겠습니다.']) expect(text).toContain(word)
})

test('초기화 뒤 지정한 모델을 고른 다음에 첫 작업을 보낸다', async () => {
  const order: string[] = []
  const sdk = { query: ({ prompt }: { prompt: AsyncIterable<unknown> }) => ({
    close: vi.fn(),
    setModel: async (model: string) => { order.push(model) },
    async *[Symbol.asyncIterator]() {
      order.push('초기화')
      const sent = prompt[Symbol.asyncIterator]().next().then(() => order.push('작업'))
      yield { type: 'system', subtype: 'init' }
      await sent
      yield { type: 'result' }
    },
  }) }
  await runSubagent({ sdk: sdk as unknown as Sdk, task: '검토', cwd: '/', env: {}, ask: vi.fn(), name: '하위', model: 'b/two' })
  expect(order).toEqual(['초기화', 'b/two', '작업'])
})

test('같은 CLI가 동시에 물어도 권한 카드 ID가 겹치지 않는다', async () => {
  const ask = vi.fn<Ask>().mockResolvedValue({ behavior: 'deny', message: '거절' })
  const sdk = { query: ({ options }: { options: { canUseTool: Ask } }) => ({
    close: vi.fn(),
    async *[Symbol.asyncIterator]() {
      await options.canUseTool('Bash', {}, { signal: new AbortController().signal, toolUseID: '1' })
      yield { type: 'result' }
    },
  }) }
  const now = vi.spyOn(Date, 'now').mockReturnValue(1)
  try {
    await Promise.all([1, 2].map(() => runSubagent({ sdk: sdk as unknown as Sdk, task: '검토', cwd: '/', env: {}, ask, name: '하위' })))
    expect(new Set(ask.mock.calls.map((c) => c[2].toolUseID)).size).toBe(2)
  } finally {
    now.mockRestore()
  }
})

test('동일한 CLI의 위임도 따로 세고 승인 대기와 실패 시 실행 표시를 해제한다', async () => {
  const states = new Map<symbol, boolean[]>()
  const activity = (id: symbol, working: boolean) => states.set(id, [...(states.get(id) ?? []), working])
  await Promise.all([
    delegate({ activity, command: 'git push origin main' }),
    delegate({ activity }),
    delegate({ activity, auth: 'missing' }),
  ])
  expect(states.size).toBe(3)
  expect([...states.values()].filter((v) => v.length === 4)).toEqual([[true, false, true, false]])
  expect([...states.values()].filter((v) => v.length === 2)).toEqual([[true, false], [true, false]])
})

test('Claude 위임 도구로 호출한 DeepSeek도 실시간 집계를 부모에게 전달한다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wwg-dsh-delegate-'))
  dirs.push(dir)
  const onMeter = vi.fn()
  const sessionDone = vi.fn()
  const tool = subagentTool({
    def: { id: 'deepseek', name: 'DeepSeek', command: process.execPath,
      args: [fileURLToPath(new URL('./fixtures/fake-acp.mjs', import.meta.url)), '', 'dsh-stream'] },
    cwd: dir, env: {}, index: createSessionIndex(join(dir, 'index.json')), ask: vi.fn(), review: vi.fn(),
    limit: createLimiter(1), onMeter, sessionDone,
  })
  const reply = await tool.handler({ task: '토큰 측정' }, {})
  expect(reply.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('답변') })
  expect(onMeter.mock.calls.some(([id, r]) => id === 'fake-1' && r.turnLive.phase === 'reasoning')).toBe(true)
  expect(onMeter.mock.lastCall![1]).toMatchObject({ turnUsageInterim: false, turnUsage: { totalTokens: 34 }, turnLive: { phase: 'done' } })
  expect(sessionDone).toHaveBeenCalledWith(expect.objectContaining({ id: 'deepseek' }), 'fake-1', undefined)
  expect(JSON.stringify(onMeter.mock.calls)).not.toContain('private-')
})
