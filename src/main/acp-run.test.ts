import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test, vi } from 'vitest'
import type { GitInfo, SessionView, WwgEvent } from '../shared/types'
import { acpSdk } from './acp'
import { createSessionIndex, type AgentDef } from './agents'
import { SessionManager, type Sdk } from './sessions'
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

function setup(def: Partial<AgentDef> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'wwg-acp-'))
  dirs.push(dir)
  const index = createSessionIndex(join(dir, 'agent-sessions.json'))
  const usage = createUsageStore(join(dir, 'usage.json'))
  const events: WwgEvent[] = []
  const manager = new SessionManager({
    sdk: {} as Sdk,
    usage,
    agents: { fake: acpSdk({ id: 'fake', name: '가짜', command: process.execPath, args: [FAKE], ...def }, index) },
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

test('자동 허용 CLI도 모델 목록만 읽을 때는 도구 사용을 허용하지 않는다', async () => {
  const { manager } = setup({ args: [FAKE, '', 'permission'], approval: 'auto' })
  expect(await manager.cliModels('fake', false)).toHaveLength(2)
})
