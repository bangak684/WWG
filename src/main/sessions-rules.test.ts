import { expect, test, vi } from 'vitest'
import type { GitInfo, WwgEvent } from '../shared/types'
import { createRuleStore } from './allow-rules'
import { REVOKE_PARTIAL, SessionManager, type Sdk } from './sessions'

// "항상 허용" 규칙이 세션 관리에 어떻게 걸리는지 본다
const DIR = '/tmp/wwg-규칙'
const NO_GIT: GitInfo = { isRepo: false, branch: null, changes: [] }
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
const signal = () => new AbortController().signal

function fakeQuery(params: { options: Record<string, any> }) {
  return {
    params,
    applyFlagSettings: vi.fn(async (_settings: unknown) => {}),
    interrupt: vi.fn(async () => undefined),
    setModel: vi.fn(async () => {}),
    setPermissionMode: vi.fn(async () => undefined),
    supportedModels: vi.fn(async () => []),
    getContextUsage: vi.fn(async () => ({ percentage: 0 })),
    close: vi.fn(),
    async *[Symbol.asyncIterator]() {
      await new Promise(() => {}) // 메시지를 내보내지 않는다
    },
  }
}

function fakeSdk(runs: ReturnType<typeof fakeQuery>[]) {
  return {
    query: vi.fn((params: { options: Record<string, any> }) => { const q = fakeQuery(params); runs.push(q); return q }),
    listSessions: vi.fn(async () => []),
    getSessionMessages: vi.fn(async () => []),
  }
}

function setup() {
  const runs: ReturnType<typeof fakeQuery>[] = []
  const acpRuns: ReturnType<typeof fakeQuery>[] = []
  const events: WwgEvent[] = []
  const rules = createRuleStore()
  const manager = new SessionManager({
    sdk: fakeSdk(runs) as unknown as Sdk,
    agents: { omp: fakeSdk(acpRuns) as unknown as Sdk },
    env: {},
    emit: (e) => events.push(e),
    readGit: vi.fn(async () => NO_GIT),
    rules,
  })
  return { manager, runs, acpRuns, events, rules }
}

const bashSuggestion = [{ type: 'addRules', behavior: 'allow', destination: 'localSettings', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }] }]

test('Claude: 제안 규칙을 항상 허용하면 저장하고, 실행 중인 같은 폴더 세션과 새 세션에 넘긴다', async () => {
  const { manager, runs } = setup()
  const a = await manager.open(DIR, null)
  const b = await manager.open(DIR, null)
  const other = await manager.open('/tmp/다른-폴더', null)
  await manager.send(a.key, '테스트 돌려줘')
  await manager.send(b.key, '옆 세션')
  await manager.send(other.key, '다른 폴더')
  expect(runs[0].params.options).not.toHaveProperty('settings')

  const result = runs[0].params.options.canUseTool('Bash', { command: 'npm test' }, { signal: signal(), toolUseID: 'r1', suggestions: bashSuggestion })
  expect(a.pending).toEqual([{ id: 'r1', kind: 'permission', toolName: 'Bash', input: { command: 'npm test' }, always: ['Bash(npm test:*)'] }])
  manager.answer(a.key, 'r1', { kind: 'allowAlways' })
  expect(await result).toEqual({ behavior: 'allow', updatedInput: { command: 'npm test' } })
  await flush()

  expect(a.allowRules.map((r) => [r.toolName, r.ruleContent])).toEqual([['Bash', 'npm test:*']])
  expect(b.allowRules).toEqual(a.allowRules)
  expect(other.allowRules).toEqual([])
  const applied = { permissions: { allow: ['Bash(npm test:*)'] } }
  expect(runs[0].applyFlagSettings).toHaveBeenCalledWith(applied)
  expect(runs[1].applyFlagSettings).toHaveBeenCalledWith(applied)
  expect(runs[2].applyFlagSettings).not.toHaveBeenCalled()

  const c = await manager.open(DIR, null)
  expect(c.allowRules).toEqual(a.allowRules)
  await manager.send(c.key, '새 세션')
  expect(runs[3].params.options.settings).toEqual(applied)
})

test('Claude: Claude Code가 다시 묻지 않기를 막은 요청에는 항상 허용이 없다', async () => {
  const { manager, runs } = setup()
  const view = await manager.open(DIR, null)
  await manager.send(view.key, '시작')
  runs[0].params.options.canUseTool('Bash', { command: 'npm test' }, { signal: signal(), toolUseID: 'r1', suggestions: bashSuggestion, suppressAlwaysAllowRule: true })
  runs[0].params.options.canUseTool('Bash', { command: 'npm test' }, { signal: signal(), toolUseID: 'r2', suggestions: bashSuggestion, matchedAskRule: { source: 'userSettings', toolName: 'Bash' } })
  runs[0].params.options.canUseTool('Edit', { file_path: 'a' }, { signal: signal(), toolUseID: 'r3', suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] })
  expect(view.pending.map((p) => 'always' in p)).toEqual([false, false, false])
  manager.answer(view.key, 'r3', { kind: 'allowAlways' }) // 화면이 보내도 규칙이 없으면 거부다
  expect(view.pending.map((p) => p.id)).toEqual(['r1', 'r2'])
})

test('Claude: 규칙을 지우면 실행 중인 세션에서도 빼고, 반영에 실패하면 알린다', async () => {
  const { manager, runs, rules } = setup()
  const [rule] = rules.add('claude', DIR, [{ toolName: 'Bash', ruleContent: 'npm test:*' }])
  const view = await manager.open(DIR, null)
  expect(view.allowRules).toEqual([rule])
  await manager.send(view.key, '시작')
  expect(runs[0].params.options.settings).toEqual({ permissions: { allow: ['Bash(npm test:*)'] } })

  await manager.removeAllowRule(view.key, rule.id)
  expect(view.allowRules).toEqual([])
  expect(runs[0].applyFlagSettings).toHaveBeenCalledWith({ permissions: null })
  await expect(manager.removeAllowRule(view.key, rule.id)).rejects.toThrow('모르는 규칙입니다')

  const [second] = rules.add('claude', DIR, [{ toolName: 'Read', ruleContent: null }])
  runs[0].applyFlagSettings.mockRejectedValueOnce(new Error('거부'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await expect(manager.removeAllowRule(view.key, second.id)).rejects.toThrow(REVOKE_PARTIAL)
  expect(rules.list('claude', DIR)).toEqual([])
})

test('다른 폴더나 다른 에이전트의 규칙은 지울 수 없다', async () => {
  const { manager, rules } = setup()
  const [rule] = rules.add('omp', DIR, [{ toolName: 'Read', ruleContent: null }])
  const view = await manager.open(DIR, null)
  await expect(manager.removeAllowRule(view.key, rule.id)).rejects.toThrow('모르는 규칙입니다')
  expect(rules.list('omp', DIR)).toEqual([rule])
})

test('ACP: 항상 허용한 명령은 다음부터 묻지 않고, 다른 명령은 묻는다. 에이전트에게는 설정을 넘기지 않는다', async () => {
  const { manager, acpRuns, runs } = setup()
  const view = await manager.open(DIR, null, 'omp')
  await manager.send(view.key, '테스트')
  const { canUseTool } = acpRuns[0].params.options
  expect(acpRuns[0].params.options).not.toHaveProperty('settings')

  const first = canUseTool('Bash', { command: 'npm test' }, { signal: signal(), toolUseID: 'p1' })
  expect(view.pending[0]).toMatchObject({ kind: 'permission', always: ['Bash(npm test)'] })
  manager.answer(view.key, 'p1', { kind: 'allowAlways' })
  expect(await first).toEqual({ behavior: 'allow', updatedInput: { command: 'npm test' } })
  expect(view.allowRules.map((r) => [r.agent, r.toolName, r.ruleContent])).toEqual([['omp', 'Bash', 'npm test']])
  expect(acpRuns[0].applyFlagSettings).not.toHaveBeenCalled()

  expect(await canUseTool('Bash', { command: 'npm test' }, { signal: signal(), toolUseID: 'p2' })).toEqual({ behavior: 'allow', updatedInput: { command: 'npm test' } })
  expect(view.pending).toEqual([])
  void canUseTool('Bash', { command: 'npm test -- --update' }, { signal: signal(), toolUseID: 'p3' })
  void canUseTool('도구', { description: '알 수 없는 도구' }, { signal: signal(), toolUseID: 'p4' })
  expect(view.pending.map((p) => [p.id, 'always' in p])).toEqual([['p3', true], ['p4', false]])

  // 같은 폴더의 Claude 세션에는 이 규칙이 없다
  const claude = await manager.open(DIR, null)
  expect(claude.allowRules).toEqual([])
  await manager.send(claude.key, '시작')
  expect(runs[0].params.options).not.toHaveProperty('settings')

  await manager.removeAllowRule(view.key, view.allowRules[0].id)
  void canUseTool('Bash', { command: 'npm test' }, { signal: signal(), toolUseID: 'p5' })
  expect(view.pending.map((p) => p.id)).toEqual(['p3', 'p4', 'p5'])
})
