import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { Desk } from './desk'
import type { SessionView } from '../shared/types'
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
    open: vi.fn(async (_dir: string, _session: unknown, _agent: string, _opts: unknown) => view('k' + views.size)),
    models: vi.fn(async () => []), setModel: vi.fn(async () => {}), setEffort: vi.fn(async () => {}),
    send: vi.fn(async (key, _text, _images, _auto, step) => {
      prompts.push({ key, stage: step.stage, instructions: step.instructions })
      views.get(key)!.state = 'running'
    }), interrupt: vi.fn(async () => {}),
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
  expect(manager.open.mock.calls.map(c => c[3])).toEqual(Array(3).fill({ delegated: true, worktreeOf: 'main' }))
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
  expect(new Desk(deps).get(job.id)).toMatchObject({ status: 'done', team: { outcome: 'pass' } })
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
