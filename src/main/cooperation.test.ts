import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { Desk } from './desk'
import type { ModelChoice, SessionView } from '../shared/types'
import type { Stage } from '../shared/desk'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const wait = () => new Promise<void>(resolve => setImmediate(resolve))
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'wwg-coop-'))
  dirs.push(root)
  const views = new Map<string, SessionView>()
  const prompts: { key: string; stage: Stage; instructions: string }[] = []
  const view = (key: string) => {
    const value = { key, agent: 'codex', workspace: root, dir: join(root, 'branch'), worktree: { path: root, branch: 'demo' },
      entries: [], sessionId: 's-' + key, state: 'idle', tasks: [], pending: [] } as unknown as SessionView
    views.set(key, value)
    return value
  }
  const leader = view('main')
  const manager = {
    teamView: () => leader, holdForTeam: vi.fn(), releaseTeam: vi.fn(async () => {}),
    openTeamMember: vi.fn(async () => view('restored')),
    open: vi.fn(async (_dir: string, _session: unknown, _agent: string, _opts: unknown) => view('k' + views.size)),
    models: vi.fn(async () => [] as ModelChoice[]),
    setModel: vi.fn(async (_key: string, _model: string) => {}), setEffort: vi.fn(async (_key: string, _effort: string | null) => {}),
    ask: vi.fn(async (_prompt: string, _opts?: unknown): Promise<string> => ''),
    cliModels: vi.fn(async (_id: string, _force?: boolean, _dir?: string): Promise<ModelChoice[]> => []),
    send: vi.fn(async (key, _text, _images, _auto, step) => {
      prompts.push({ key, stage: step.stage, instructions: step.instructions })
      views.get(key)!.state = 'running'
    }), interrupt: vi.fn(async (_key: string, _fromTeam?: boolean) => {}),
  }
  const deps = { root, manager, agents: () => ['codex','deepseek'], folders: () => [root], notify: vi.fn(), emit: vi.fn() }
  const desk = new Desk(deps)
  const req = { type: 'team', key: 'main', prompt: '목록 구현', build: 'build', test: 'qa', review: 'review', limit: 1 }
  const state = (key: string, state: SessionView['state']) => {
    views.get(key)!.state = state
    desk.observe({ type: 'patch', key, patch: { state } })
  }
  const answer = async (key: string, text: string, error?: string) => {
    const s = views.get(key)!
    s.entries.push({ id: String(s.entries.length), kind: 'assistant', text })
    desk.result(key, error)
    state(key, 'idle')
    await wait()
  }
  return { req, desk, manager, prompts, answer, state, leader, deps }
}
const passed = '재현 테스트 통과\nWWG_VERDICT: PASS'

test('협업은 승인을 존중하고 같은 워크트리에서 독립 검토를 마친 뒤 구현 세션을 재사용한다', async () => {
  const { req, desk, manager, prompts, answer, state, deps } = setup()
  desk.saveRoles(desk.roles.map(r => r.id === 'qa' ? { ...r, agent: 'deepseek', model: 'm', effort: 'high' } : r))
  const job = desk.collaborate(req)
  await wait()
  expect(desk.active).toBe(2)
  expect(prompts.map(p => p.stage)).toEqual(['plan'])
  await answer('main', '설계 완료')
  expect(prompts[1]).toMatchObject({ stage: 'build', key: 'k1' })
  state('k1','requires_action')
  expect(job.status).toBe('waiting')
  expect(prompts).toHaveLength(2)
  await answer('k1','작업 내용')
  expect(manager.open).toHaveBeenCalledTimes(3)
  const delegated = { delegated: true, worktreeOf: 'main' }
  expect(manager.open.mock.calls.map(c => c[3])).toEqual([delegated, { ...delegated, reviewOnly: true }, delegated])
  expect(manager.setModel).toHaveBeenCalledWith('k3', 'm')
  expect(manager.setEffort).toHaveBeenCalledWith('k3', 'high')
  expect(prompts.slice(2).map(p => p.stage)).toEqual(['review','test'])
  await answer('k3',passed)
  expect(prompts).toHaveLength(4)
  await answer('k2','오류 있음\nWWG_VERDICT: FIX')
  expect(prompts[4]).toMatchObject({ stage: 'fix', key: 'k1' })
  expect(prompts[4].instructions).toContain('오류 있음')
  await answer('k1','재수정 완료')
  await answer('k4',passed)
  await answer('k5',passed)
  expect(prompts[7]).toMatchObject({ stage: 'report', key: 'main' })
  await answer('main','종합 답변')
  expect(job).toMatchObject({ status: 'done', team: { outcome: 'pass', round: 1 }, answer: '종합 답변' })
  expect(manager.releaseTeam).toHaveBeenCalledTimes(1)
  expect(desk.active).toBe(0)
  const restored = new Desk(deps)
  expect(restored.get(job.id)).toMatchObject({ status: 'done', team: { outcome: 'pass' } })
  const testJob = restored.jobs.find(j => j.agent === 'deepseek' && j.step?.stage === 'test')!
  await expect(restored.openTeamMember(testJob.id)).resolves.toMatchObject({ key:'restored' })
  expect(manager.openTeamMember).toHaveBeenCalledWith(deps.root,'s-k3','deepseek',true)
  await expect(restored.openTeamMember(job.id)).rejects.toThrow('담당자별 결과')
  await expect(new Desk({ ...deps,agents:() => ['codex'] }).openTeamMember(testJob.id)).rejects.toThrow('담당자별 결과')
  await expect(new Desk({ ...deps,folders:() => [] }).openTeamMember(testJob.id)).rejects.toThrow('담당자별 결과')
  expect(manager.openTeamMember).toHaveBeenCalledTimes(1)
  desk.remove(job.id)
  expect(desk.jobs).toHaveLength(0)
})

test('한 단계가 실패하거나 취소되면 동료 작업도 취소하고 더 이상 요청하지 않는다', async () => {
  for (const cancel of [true, false]) {
    const { req, desk, manager, prompts, answer } = setup()
    const job = desk.collaborate(req)
    await wait()
    await answer('main','계획')
    await answer('k1','구현')
    if (cancel) await desk.control(job.id, 'cancel')
    else await answer('k2', '실패', '한도 초과')
    await wait()
    expect(job.status).toBe(cancel ? 'canceled' : 'failed')
    expect(manager.interrupt).toHaveBeenCalledWith('k3', true)
    expect(desk.active).toBe(0)
    expect(prompts).toHaveLength(4)
    expect(manager.releaseTeam).toHaveBeenCalledTimes(1)
    await answer('k3',passed)
    expect(prompts).toHaveLength(4)
  }
})

test('잘못된 역할과 상한, 하위 세션, 승인 우회용 속성을 거절한다', () => {
  const { req, desk, leader, prompts } = setup()
  for (const bad of [{ build: 'abc' }, { test: 'build' }, { limit: 3 }, { limit: -1 }, { prompt: '  ' }, { dir: '/' }])
    expect(() => desk.collaborate({ ...req, ...bad })).toThrow()
  leader.subagent = true
  expect(() => desk.collaborate(req)).toThrow()
  expect(prompts).toHaveLength(0)
  expect(desk.jobs).toHaveLength(0)
})

test('CLI가 초기 모델 설정 중 응답하지 않아도 취소하면 자리를 즉시 돌려준다',async () => {
  const { req, desk, manager, prompts } = setup()
  let resume!: () => void
  manager.models.mockImplementationOnce(() => new Promise(resolve => { resume = () => resolve([]) }))
  const root = desk.collaborate(req)
  await wait()
  await desk.control(root.id,'cancel')
  await wait()
  expect(root.status).toBe('canceled')
  expect(desk.active).toBe(0)
  expect(manager.releaseTeam).toHaveBeenCalledTimes(1)
  resume()
  await wait()
  expect(prompts).toHaveLength(0)
})

test('AI 팀 구성은 설치된 CLI와 모델 목록을 보고 역할과 모델을 제안받아 검사한다', async () => {
  const { desk, manager, deps } = setup()
  manager.cliModels.mockImplementation(async (id: string) => id === 'codex'
    ? [{ value: 'gpt-5-codex', displayName: 'GPT-5 Codex', supportsAutoMode: false, effortChoices: [{ value: 'high', displayName: 'High' }] }]
    : [{ value: 'deepseek-chat', displayName: 'DeepSeek Chat', supportsAutoMode: false }])
  manager.ask.mockResolvedValue('설명\n```json\n' + JSON.stringify({
    summary: '구현과 검증을 나눕니다',
    limit: 5,
    build: { name: ' 구현 ', instructions: ' 코드를 구현하세요 ', agent: 'codex', model: 'GPT-5 Codex', effort: 'high' },
    review: { name: '검토', instructions: '검토하세요', agent: 'deepseek', model: 'deepseek-chat', effort: 'nope' },
    test: { name: '테스트', instructions: '테스트하세요', agent: 'deepseek', model: '', effort: '' },
  }) + '\n```')
  const plan = await desk.planTeam({ key: 'main', prompt: '결제 버그를 고쳐줘' })
  expect(plan).toEqual({
    summary: '구현과 검증을 나눕니다', limit: 2,
    build: { id: 'ai-build', name: '구현', instructions: '코드를 구현하세요', agent: 'codex', model: 'gpt-5-codex', effort: 'high' },
    review: { id: 'ai-review', name: '검토', instructions: '검토하세요', agent: 'deepseek', model: 'deepseek-chat', effort: '' },
    test: { id: 'ai-test', name: '테스트', instructions: '테스트하세요', agent: 'deepseek', model: '', effort: '' },
  })
  const [prompt, opts] = manager.ask.mock.calls[0] as unknown as [string, { dir: string; agent: string }]
  expect(prompt).toContain('결제 버그를 고쳐줘')
  expect(prompt).toContain('gpt-5-codex')
  expect(prompt).toContain('deepseek-chat')
  expect(opts).toMatchObject({ dir: join(deps.root, 'branch'), agent: 'codex' })
})

test('AI 팀 구성이 형식이나 CLI·모델을 벗어나면 거절한다', async () => {
  const { desk, manager } = setup()
  manager.cliModels.mockResolvedValue([{ value: 'm', displayName: 'M', supportsAutoMode: false }])
  const base = {
    summary: '', limit: 1,
    build: { name: '구현', instructions: 'x', agent: 'codex', model: '', effort: '' },
    review: { name: '검토', instructions: 'x', agent: 'codex', model: '', effort: '' },
    test: { name: '테스트', instructions: 'x', agent: 'codex', model: '', effort: '' },
  }
  manager.ask.mockResolvedValue('설명만 있고 JSON이 없습니다')
  await expect(desk.planTeam({ key: 'main', prompt: '목표' })).rejects.toThrow('JSON')
  manager.ask.mockResolvedValue(JSON.stringify({ ...base, build: { ...base.build, agent: 'unknown' } }))
  await expect(desk.planTeam({ key: 'main', prompt: '목표' })).rejects.toThrow('쓸 수 없는 CLI')
  manager.ask.mockResolvedValue(JSON.stringify({ ...base, build: { ...base.build, model: 'nope' } }))
  await expect(desk.planTeam({ key: 'main', prompt: '목표' })).rejects.toThrow('찾지 못했습니다')
  await expect(desk.planTeam({ key: 'main', prompt: '  ' })).rejects.toThrow()
})

test('AI가 정한 역할과 모델로 협업을 시작하면 그 이름과 지침, 모델을 쓴다', async () => {
  const { req, desk, manager, prompts, answer } = setup()
  const roles = {
    build: { id: 'ai-build', name: '백엔드 구현', instructions: '서버 코드를 구현하세요', agent: 'codex', model: 'gpt-5', effort: 'high' },
    review: { id: 'ai-review', name: '보안 검토', instructions: '보안을 검토하세요', agent: 'deepseek', model: 'ds', effort: '' },
    test: { id: 'ai-test', name: '회귀 테스트', instructions: '테스트를 작성하세요', agent: 'codex', model: 'gpt-5-mini', effort: '' },
  }
  const job = desk.collaborate({ ...req, build: 'ai-build', review: 'ai-review', test: 'ai-test', roles, limit: 0 })
  await wait()
  await answer('main', '계획')
  expect(prompts[1].instructions).toContain('담당 역할 · 백엔드 구현')
  expect(prompts[1].instructions).toContain('서버 코드를 구현하세요')
  expect(manager.setModel).toHaveBeenCalledWith('k1', 'gpt-5')
  expect(manager.setEffort).toHaveBeenCalledWith('k1', 'high')
  expect(desk.jobs.find(j => j.step?.stage === 'build')?.roleName).toBe('백엔드 구현')
  await answer('k1', '구현 끝')
  expect(manager.setModel.mock.calls.map(c => c[1])).toEqual(expect.arrayContaining(['gpt-5', 'ds', 'gpt-5-mini']))
  expect(prompts.slice(2).map(p => p.instructions).join('\n')).toContain('보안을 검토하세요')
  await desk.control(job.id, 'cancel')
  await wait()
  expect(job.status).toBe('canceled')
})

test('AI 역할의 id나 CLI가 맞지 않으면 협업을 시작하지 않는다', () => {
  const { req, desk } = setup()
  const roles = {
    build: { id: 'ai-build', name: '구현', instructions: '구현하세요', agent: 'codex', model: '', effort: '' },
    review: { id: 'ai-review', name: '검토', instructions: '검토하세요', agent: 'codex', model: '', effort: '' },
    test: { id: 'ai-test', name: '테스트', instructions: '테스트하세요', agent: 'codex', model: '', effort: '' },
  }
  expect(() => desk.collaborate({ ...req, build: 'ai-build', review: 'ai-review', test: 'ai-test', roles: { ...roles, review: { ...roles.review, id: 'ai-build' } } })).toThrow('역할을 다시 선택하세요')
  expect(() => desk.collaborate({ ...req, build: 'ai-build', review: 'ai-review', test: 'ai-test', roles: { ...roles, build: { ...roles.build, agent: 'unknown' } } })).toThrow('사용 가능한 CLI')
  expect(desk.jobs).toHaveLength(0)
})

test('빠름 수준은 코드 검토를 건너뛰고 재수정 횟수를 0으로 맞춘다', async () => {
  const { req, desk, manager, prompts, answer } = setup()
  const job = desk.collaborate({ ...req, level: 'quick', limit: 2 })
  await wait()
  expect(job.team).toMatchObject({ limit: 0, level: 'quick' })
  await answer('main', '계획')
  await answer('k1', '구현 끝')
  expect(prompts.map((p) => p.stage)).toEqual(['plan', 'build', 'test'])
  expect(manager.open).toHaveBeenCalledTimes(2)
  await answer('k2', passed)
  expect(prompts.at(-1)).toMatchObject({ stage: 'report', key: 'main' })
  await answer('main', '요약')
  expect(job).toMatchObject({ status: 'done', team: { outcome: 'pass', level: 'quick', limit: 0 } })
  expect(prompts.at(-1)?.instructions).toContain('WWG 자동 협업 종료 · 테스트 통과')
  expect(manager.releaseTeam).toHaveBeenCalledWith(job.id,undefined,{ status:'done',text:'테스트를 통과했습니다.' })
})

test('정밀 수준은 구현 전에 계획 검토 단계를 한 번 더 실행한다', async () => {
  const { req, desk, prompts, answer } = setup()
  const job = desk.collaborate({ ...req, level: 'thorough', limit: 0 })
  await wait()
  await answer('main', '계획')
  expect(prompts[1]).toMatchObject({ stage: 'check', key: 'k1' })
  expect(prompts[1].instructions).toContain('담당 역할 · 코드 검토')
  expect(desk.jobs.find((j) => j.step?.stage === 'check')).toMatchObject({ roleName: '코드 검토' })
  await answer('k1', '계획 보완 의견')
  await answer('k2', '구현 끝')
  expect(prompts.map((p) => p.stage)).toEqual(['plan', 'check', 'build', 'review', 'test'])
  await answer('k3', passed)
  await answer('k4', passed)
  await answer('main', '요약')
  expect(job).toMatchObject({ status: 'done', team: { outcome: 'pass', level: 'thorough' } })
})

test('AI 팀 구성에도 협업 수준을 알려 주고 빠름이면 재수정 횟수를 0으로 맞춘다', async () => {
  const { desk, manager } = setup()
  manager.cliModels.mockResolvedValue([{ value: 'm', displayName: 'M', supportsAutoMode: false }])
  const role = { name: '역할', instructions: '지침', agent: 'codex', model: '', effort: '' }
  manager.ask.mockResolvedValue(JSON.stringify({ summary: '', limit: 2, build: role, review: role, test: role }))
  const plan = await desk.planTeam({ key: 'main', prompt: '목표', level: 'quick' })
  expect(plan.limit).toBe(0)
  expect(manager.ask.mock.calls[0][0]).toContain('협업 수준: 빠름')
  const thorough = await desk.planTeam({ key: 'main', prompt: '목표', level: 'thorough' })
  expect(thorough.limit).toBe(2)
  expect(manager.ask.mock.calls[1][0]).toContain('협업 수준: 정밀')
})

const routedRole = (id: string, agent = 'codex') => ({ id, name: id, instructions: id + ' 전담', agent, model: '', effort: '' })
const routing = {
  parallel: 2, heavy: routedRole('heavy'), writer: routedRole('writer'),
  front: { ...routedRole('front', 'deepseek'), model: 'front-model', effort: 'high' },
}
const split = JSON.stringify({ tasks: [
  { kind: 'heavy', title: '검색', task: '쿼리 작성', scope: ['api'] },
  { kind: 'front', title: '검색창', task: '폼 구현', scope: ['ui'] },
  { kind: 'writer', title: '인터페이스', task: '문서화', scope: ['api/README.md'] },
] })

const broad = JSON.stringify({ tasks: JSON.parse(split).tasks.slice(0,2).map((t: object) => ({ ...t,scope:['src','README.md'] })) })

test('범위 확인을 병렬로 시작하고 같은 파일이 남으면 첫 담당자의 완료 뒤에만 두 번째 쓰기를 연다', async () => {
  const { req,desk,manager,prompts,answer,deps } = setup()
  const root = desk.collaborate({ ...req,routing })
  await wait()
  await answer('main',broad)
  await vi.waitFor(() => expect(prompts.map(p => p.stage)).toEqual(['plan','inspect','inspect']))
  expect(manager.open.mock.calls.every(c => (c[3] as {reviewOnly:boolean}).reviewOnly)).toBe(true)
  expect(prompts.slice(1).every(p => p.instructions.includes('구현하거나 변경하지 마세요'))).toBe(true)
  await answer('k1','{"writes":["src/menu.ts"]}')
  expect(prompts.at(-1)).toMatchObject({ key:'k3',stage:'build',instructions:expect.stringContaining('수정 범위 · src/menu.ts') })
  await answer('k2','{"writes":["src/MENU.ts"]}')
  expect(prompts).toHaveLength(4)
  expect(root.team!.board!.tasks[1].conflicts).toEqual([1])
  await answer('k3','첫 변경')
  expect(prompts.at(-1)).toMatchObject({ key:'k4',stage:'build',instructions:expect.stringContaining('첫 변경') })
  await desk.control(root.id,'cancel')
  expect(new Desk(deps).get(root.id).team?.board).toEqual(root.team?.board)
})

test('수정 대상 확인 도중 취소하면 두 조회를 중단하고 늦게 도착한 결과로 쓰기를 열지 않는다', async () => {
  const { req,desk,manager,prompts,answer } = setup()
  const root = desk.collaborate({ ...req,routing })
  await wait()
  await answer('main',broad)
  await vi.waitFor(() => expect(prompts.map(p => p.stage)).toEqual(['plan','inspect','inspect']))
  await desk.control(root.id,'cancel')
  expect(manager.interrupt.mock.calls.map(c => c[0]).sort()).toEqual(['k1','k2'])
  await answer('k2','{"writes":["src/ui.ts"]}')
  expect(prompts).toHaveLength(3)
  expect(root.status).toBe('canceled')
  expect(desk.active).toBe(0)
})

test('리드가 역할별 워커를 배정하고 검토자가 지정한 담당자만 재수정한 뒤 새 검증 세션을 연다', async () => {
  const { req, desk, manager, prompts, answer, state, deps } = setup()
  const root = desk.collaborate({ ...req, routing })
  await wait()
  expect(prompts[0].instructions).toContain('리드')
  await answer('main', split)
  await vi.waitFor(() => expect(prompts).toHaveLength(3))
  expect(root.team?.board?.tasks.map(t => t.after)).toEqual([[], [], [1]])
  expect(manager.open.mock.calls.map(c => c[2])).toEqual(['codex', 'deepseek'])
  expect(manager.setModel).toHaveBeenCalledWith('k2', 'front-model')
  expect(manager.setEffort).toHaveBeenCalledWith('k2', 'high')
  expect(prompts[1].instructions).toContain('heavy 전담')
  expect(prompts[2].instructions).toContain('수정 범위 · ui')
  state('k2', 'requires_action')
  await answer('k1', '쿼리 구현 완료')
  expect(root.status).toBe('waiting')
  expect(prompts[3]).toMatchObject({ key: 'k3', stage: 'build' })
  expect(prompts[3].instructions).toContain('쿼리 구현 완료')
  await answer('k3', '문서 수정 완료')
  expect(prompts).toHaveLength(4)
  await answer('k2', '폼 구현 완료')
  expect(prompts.slice(4).map(p => p.stage)).toEqual(['review', 'test'])
  expect(prompts[4].instructions).not.toContain('폼 구현 완료')
  expect(manager.open.mock.calls[3][3]).toEqual({ worktreeOf: 'main', delegated: true, reviewOnly: true })
  expect(manager.open.mock.calls[4][3]).not.toHaveProperty('reviewOnly')
  await answer('k4', '폼 레이블이 없음\nWWG_FIX: 2\nWWG_VERDICT: FIX')
  await answer('k5', passed)
  expect(prompts.slice(6)).toMatchObject([{ key: 'k2', stage: 'fix' }])
  expect(prompts[6].instructions).toContain('폼 레이블이 없음')
  await answer('k2', '레이블 수정 완료')
  await answer('k6', passed)
  await answer('k7', passed)
  expect(prompts[9]).toMatchObject({ stage: 'report', key: 'main' })
  expect(prompts[9].instructions).toContain('레이블 수정 완료')
  await answer('main', '정리 완료')
  expect(desk.active).toBe(0)
  expect(root).toMatchObject({ status: 'done', team: { outcome: 'pass', round: 1 } })
  expect(new Desk(deps).get(root.id).team?.board).toEqual(root.team?.board)
})

test('선택한 대체 CLI는 사용 한도 오류에서만 한 번 동작하고 다시 실패하면 다른 워커도 멈춘다', async () => {
  for (const quota of [true, false]) {
    const { desk, req, manager, answer, prompts } = setup()
    const root = desk.collaborate({ ...req, routing: { ...routing, fallback: { agent: 'deepseek', model: 'backup', effort: '' } } })
    await wait()
    await answer('main', split)
    await vi.waitFor(() => expect(prompts).toHaveLength(3))
    await answer('k1', '', quota ? 'HTTP 429 rate limit' : '요청 거부')
    if (quota) {
      expect(prompts[3]).toMatchObject({ key: 'k3', stage: 'build' })
      expect(prompts[3].instructions).toContain('남은 작업만')
      expect(desk.jobs.at(-1)).toMatchObject({ agent: 'deepseek', model: 'backup', step: { taskId: 1, fallback: true } })
      await answer('k3', '', 'quota exceeded')
    }
    expect(prompts).toHaveLength(quota ? 4 : 3)
    expect(manager.interrupt).toHaveBeenCalledWith('k2', true)
    expect(root.status).toBe('failed')
    expect(desk.active).toBe(0)
  }
})

test('계획 검토가 끝나기 전에는 워커를 시작하지 않으며 취소는 대기 중인 배정에도 적용된다', async () => {
  const { req, desk, manager, answer, prompts } = setup()
  const root = desk.collaborate({ ...req, routing: { ...routing, advisor: routedRole('advisor') } })
  await wait()
  await answer('main', split)
  expect(manager.open.mock.calls[0][3]).toMatchObject({ reviewOnly: true })
  expect(prompts.slice(1)).toMatchObject([{ stage: 'check' }])
  await answer('k1', '검색어가 없을 때도 확인')
  await vi.waitFor(() => expect(prompts).toHaveLength(4))
  expect(prompts[2].instructions).toContain('검색어가 없을 때도 확인')
  await desk.control(root.id, 'cancel')
  await wait()
  expect(manager.interrupt.mock.calls.map(c => c[0])).toEqual(['k2', 'k3'])
  await answer('k2', '늦은 응답')
  expect(prompts).toHaveLength(4)
  expect(root.status).toBe('canceled')
})

test('알 수 없는 CLI와 의도하지 않은 권한, 병렬도 초과, 같은 폴더의 중복 실행을 거절한다', async () => {
  const { req, desk } = setup()
  for (const bad of [{ parallel: 0 }, { parallel: 5 }, { writer: routedRole('writer', 'disabled') }, { allow: true },
    { fallback: { agent: 'disabled', model: '', effort: '' } }]) {
    expect(() => desk.collaborate({ ...req, routing: { ...routing, ...bad } })).toThrow()
  }
  const root = desk.collaborate({ ...req, routing: { ...routing, parallel: 4 } })
  expect(desk.active).toBe(4)
  expect(() => desk.collaborate({ ...req, routing })).toThrow('이미 협업')
  expect(() => desk.collaborate({ ...req, routing: { ...routing, parallel: 3 } })).toThrow('3자리')
  await desk.control(root.id, 'cancel')
  await wait()
  expect(desk.active).toBe(0)
})

test('중복 취소 시 실행 중인 동료를 모두 중단한 뒤에만 팀을 해제한다', async () => {
  const { req, desk, manager, answer } = setup()
  const job = desk.collaborate(req)
  await wait()
  await answer('main', '구현 계획')
  await answer('k1', '작업 완료')
  const stopping: (() => void)[] = []
  manager.interrupt.mockImplementation(() => new Promise<void>(resolve => stopping.push(resolve)))
  const a = desk.control(job.id, 'cancel')
  const b = desk.control(job.id, 'cancel')
  await wait()
  expect(manager.interrupt).toHaveBeenCalledTimes(2)
  expect(manager.releaseTeam).not.toHaveBeenCalled()
  expect(desk.active).toBeGreaterThan(0)
  stopping[0]()
  await wait()
  expect(manager.releaseTeam).not.toHaveBeenCalled()
  stopping[1]()
  await Promise.all([a,b])
  await wait()
  expect(manager.releaseTeam).toHaveBeenCalledTimes(1)
  expect(desk.active).toBe(0)
  expect(job.status).toBe('canceled')
})

test('새 담당자의 폴더 검증이 실패하면 아직 인계하지 않은 세션도 닫는다', async () => {
  const { req, desk, manager, answer, leader } = setup()
  manager.open.mockResolvedValueOnce({ ...leader, key: 'wrong', dir: join(leader.dir, 'wrong'), subagent: true })
  const job = desk.collaborate(req)
  await wait()
  await answer('main', '구현 계획')
  expect(job.status).toBe('failed')
  expect(manager.releaseTeam).toHaveBeenCalledWith(job.id, 'wrong')
  expect(desk.active).toBe(0)
})

test('실패한 단계와 루트 작업에 인증 헤더나 키 원문을 저장하지 않는다', async () => {
  const { req, desk, answer, deps } = setup()
  const secret = 'testkey_0123456789abcdef'
  const job = desk.collaborate(req)
  await wait()
  await answer('main', '구현 계획')
  await answer('k1', '', '오류 Authorization: Bearer ' + secret)
  expect(job.status).toBe('failed')
  expect(job.error).toContain('••••')
  expect(JSON.stringify(new Desk(deps).jobs)).not.toContain(secret)
})

test('자동 검토는 단계별 협업에서도 실행과 쓰기 도구를 열지 않는다', async () => {
  const { req, desk, answer, manager } = setup()
  const job = desk.collaborate({ ...req, level: 'thorough' })
  await wait()
  await answer('main', '구현 계획')
  expect(manager.open.mock.calls.at(-1)?.[3]).toMatchObject({ reviewOnly: true })
  await answer('k1', '계획 확인')
  await answer('k2', '구현')
  expect(manager.open.mock.calls[2][3]).toMatchObject({ reviewOnly: true })
  expect(manager.open.mock.calls[3][3]).not.toHaveProperty('reviewOnly')
  await desk.control(job.id, 'cancel')
})

test('팀을 직접 실행해도 명시한 조사 제한을 배정과 교차 검토까지 지킨다', async () => {
  const { req, desk, manager, prompts, answer } = setup()
  const prompt = '소스는 건드리지 말고 목록과 검색창을 나누어 조사해 줘.'
  expect(() => desk.collaborate({ ...req,prompt })).toThrow('조사만 요청')
  expect(manager.send).not.toHaveBeenCalled()
  const root = desk.collaborate({ ...req, prompt, routing })
  await wait()
  expect(prompts[0].instructions).toContain('조사 전용')
  expect(root.team).toMatchObject({ limit:0, board:{ inspect:true } })
  await answer('main', JSON.stringify({ tasks:JSON.parse(split).tasks.slice(0,2) }))
  await vi.waitFor(() => expect(prompts).toHaveLength(3))
  expect(prompts.slice(1).every(p => p.stage === 'inspect' && p.instructions.includes('구현하거나 변경하지 마세요'))).toBe(true)
  await answer('k1', '검색 목록 현황')
  await answer('k2', '검색 UI 현황')
  await vi.waitFor(() => expect(prompts.at(-1)?.stage).toBe('review'))
  expect(manager.open.mock.calls).toHaveLength(3)
  for (const c of manager.open.mock.calls) expect(c[3]).toMatchObject({ reviewOnly:true })
  await answer('k3', passed)
  await vi.waitFor(() => expect(prompts.at(-1)?.stage).toBe('report'))
  await answer('main','조사 결과입니다.')
  await vi.waitFor(() => expect(root.status).toBe('done'))
  expect(prompts.map(p => p.stage)).toEqual(['plan','inspect','inspect','review','report'])
})

test('잘못된 조사 계획을 일반 구현 작업으로 대체하지 않는다', async () => {
  const { req, desk, manager, answer } = setup()
  const root = desk.collaborate({ ...req, prompt:'파일 수정 없이 두 가지 원인을 분석만 해줘.', routing })
  await wait()
  await answer('main', '배정할 수 없음')
  await vi.waitFor(() => expect(root.status).toBe('failed'))
  expect(root.error).toContain('조사 범위')
  expect(manager.open).not.toHaveBeenCalled()
  expect(desk.active).toBe(0)
})

test('같은 작업 폴더의 다른 별칭으로도 두 팀이 동시에 수정하지 않는다', async () => {
  const { req,desk,leader,manager } = setup()
  const alias = join(leader.workspace!, 'alias')
  const other = join(leader.workspace!, 'other')
  mkdirSync(leader.dir)
  mkdirSync(other)
  symlinkSync(leader.dir,alias,'dir')
  const root = desk.collaborate({ ...req,routing })
  const second = { ...leader,key:'alias',dir:alias }
  manager.teamView = () => second
  expect(desk.canDelegate(second,2)).toBe(false)
  expect(desk.canDelegate({ ...second,dir:other },2)).toBe(true)
  expect(() => desk.collaborate({ ...req,routing,key:second.key })).toThrow('이미 협업')
  await desk.control(root.id,'cancel')
  await wait()
  expect(desk.canDelegate(second,2)).toBe(true)
})
