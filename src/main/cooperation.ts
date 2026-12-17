import { randomUUID } from 'node:crypto'
import { CLAUDE, PAUSED_MESSAGE, pausedModel, type SessionView } from '../shared/types'
import { ended, OUTCOMES, STAGES, type Job, type Role, type TeamInput, type Stage } from '../shared/desk'
import type { SessionManager } from './sessions'
import { runTeam, verdict, type StepRequest } from './team'

type Crew = Record<'build' | 'review' | 'test', Role>
type Run = { root: Job; leader: SessionView; crew: Crew; builder?: SessionView; stopped: boolean; abort: AbortController; tasks: Map<string, (error?: string) => void> }
type Hooks = {
  manager: Pick<SessionManager, 'open' | 'send' | 'models' | 'setModel' | 'setEffort' | 'interrupt'> &
    Partial<Pick<SessionManager, 'teamView' | 'holdForTeam' | 'releaseTeam'>>
  now: () => number
  roles: () => Role[]
  agents: () => string[]
  folders: () => string[]
  insert: (job: Job) => void
  list: () => Job[]
  change: (job: Job, status: Job['status'], reason?: string) => void
  opened: (view: SessionView) => void
  track: (job: Job, view: SessionView) => void
}
const errorText = (e: unknown) => e instanceof Error ? e.message : '협업을 진행할 수 없습니다.'
const canceled = '자동 협업을 취소했습니다.'

// 작업 목록을 재사용하되 시작·완료는 실제 세션 이벤트로 판단한다. 앱을 재실행해도 작업을 임의로 재전송하지 않는다.
export class Cooperation {
  private runs = new Map<string, Run>()
  constructor(private hooks: Hooks) {}
  get slots() { return this.runs.size * 2 } // 검토와 테스트가 동시에 실행될 자리를 확보한다.
  private allowed(agent: string, model?: string | null) {
    if (agent === CLAUDE || (model && pausedModel(model))) throw new Error(PAUSED_MESSAGE)
    if (!this.hooks.agents().includes(agent)) throw new Error('사용 가능한 CLI가 지정된 역할을 선택하세요.')
  }
  start(a: TeamInput) {
    const h = this.hooks
    const leader = h.manager.teamView?.(a.key)
    if (!leader || !h.folders().includes(leader.workspace ?? leader.dir) || leader.subagent) throw new Error('프로젝트의 메인 대화에서 시작하세요.')
    this.allowed(leader.agent, leader.model)
    const pick = (id: string) => {
      const role = h.roles().find(r => r.id === id)
      if (!role) throw new Error('역할을 다시 선택하세요.')
      this.allowed(role.agent, role.model)
      return { ...role }
    }
    const crew = { build: pick(a.build), review: pick(a.review), test: pick(a.test) }
    if (new Set([a.build, a.review, a.test]).size !== 3) throw new Error('구현, 검토, 테스트에 서로 다른 역할을 선택하세요.')
    const now = h.now()
    const id = randomUUID()
    const root: Job = { id, group: id, dir: leader.workspace ?? leader.dir, key: leader.key, sessionId: leader.sessionId ?? undefined,
      source: 'app', created: now, updated: now, status: 'running', agent: leader.agent, model: leader.model ?? '', effort: leader.effort ?? '',
      prompt: a.prompt, roleName: '자동 협업', team: { stage: 'plan', round: 0, limit: a.limit },
      worktree: !!leader.worktree, environment: '', files: [], artifacts: [], updates: [], answer: '', error: '' }
    const run: Run = { root, leader, crew, stopped: false, abort: new AbortController(), tasks: new Map() }
    h.manager.holdForTeam!(leader.key, id)
    this.runs.set(id, run)
    try { h.insert(root) } catch (err) {
      this.runs.delete(id)
      void h.manager.releaseTeam?.(id)
      throw err
    }
    void this.perform(run).catch(err => console.error('WWG: 협업 종료 상태를 저장하지 못했습니다.', err))
    return root
  }
  private async perform(run: Run) {
    const { root } = run
    const h = this.hooks
    let problem = ''
    let status: Job['status'] = 'done'
    try {
      const interrupted = new Promise<never>((_, reject) => run.abort.signal.addEventListener('abort', () => reject(new Error(canceled)), { once: true }))
      const result = await Promise.race([interrupted, runTeam(root.prompt, root.team!.limit, step => this.step(run, step))])
      this.check(run)
      root.answer = result.answer
      root.team!.outcome = result.outcome
      if (result.outcome !== 'pass') {
        problem = OUTCOMES[result.outcome]
        status = 'failed'
      }
    } catch (err) {
      status = run.stopped ? 'canceled' : 'failed'
      problem = run.stopped ? canceled : errorText(err)
      await this.stop(run)
    } finally {
      try { await h.manager.releaseTeam?.(root.id, undefined, { status, text: problem || '검토와 테스트를 통과했습니다.' }) }
      finally {
        this.runs.delete(root.id)
        root.sessionId = run.leader.sessionId ?? undefined
        h.change(root, status, problem)
      }
    }
  }
  private check(run: Run) {
    if (run.stopped) throw new Error(canceled)
    if (!this.hooks.folders().includes(run.root.dir)) throw new Error('프로젝트가 닫혀 협업을 중단했습니다.')
  }
  private role(run: Run, stage: Stage) {
    if (stage === 'plan' || stage === 'report') return undefined
    return run.crew[stage === 'fix' ? 'build' : stage]
  }
  private async step(run: Run, step: StepRequest) {
    this.check(run)
    const { root, leader } = run
    const h = this.hooks
    const { stage, round } = step
    const role = this.role(run, stage)
    const agent = role?.agent ?? leader.agent
    this.allowed(agent, role?.model ?? leader.model)
    const now = h.now()
    const job: Job = { id: randomUUID(), group: root.id, dir: root.dir, source: 'app', created: now, updated: now,
      status: 'starting', agent, model: role?.model ?? leader.model ?? '', effort: role?.effort ?? leader.effort ?? '',
      prompt: root.prompt, worktree: !!leader.worktree, environment: '', files: [], artifacts: [], updates: [], answer: '', error: '',
      step: { stage, round }, role: role?.id, roleName: role?.name ?? '메인 에이전트', roleInstructions: role?.instructions }
    root.updated = now
    root.team!.stage = stage === 'test' ? 'review' : stage
    root.team!.round = round
    h.insert(job)
    try {
      let view = leader
      if (role) {
        if (stage === 'fix') {
          if (!run.builder) throw new Error('구현 세션을 찾지 못했습니다.')
          view = run.builder
        } else {
          view = await h.manager.open(root.dir, null, agent, {
            delegated: true, ...(leader.worktree ? { worktreeOf: leader.key } : {}),
          })
          if (run.stopped) { await h.manager.releaseTeam?.(root.id, view.key); throw new Error(canceled) }
          this.check(run)
          if (view.dir !== leader.dir) throw new Error('작업 폴더가 달라 협업을 중단했습니다.')
          h.manager.holdForTeam!(view.key, root.id)
          job.key = view.key
          h.opened(view)
          if (stage === 'build') run.builder = view
          await h.manager.models(view.key)
          this.check(run)
          if (job.model) await h.manager.setModel(view.key, job.model)
          this.check(run)
          if (job.effort) await h.manager.setEffort(view.key, job.effort)
        }
      } else await h.manager.models(view.key)
      this.check(run)
      job.key = view.key
      job.sessionId = view.sessionId ?? undefined
      if (!role) root.sessionId = job.sessionId
      const header = role ? ['담당 역할 · ' + role.name, role.instructions, step.instructions].join('\n\n') : step.instructions
      const shown = stage === 'report' ? '' : stage === 'fix' ? '검토 의견 반영 · ' + round + '회차' :
        role ? '[' + role.name + (round ? ' ' + round + '차' : '') + '] ' + root.prompt : root.prompt
      h.track(job, view)
      h.change(job, 'running')
      await new Promise<void>((resolve, reject) => {
        run.tasks.set(job.id, error => error ? reject(new Error(error)) : resolve())
        void h.manager.send(view.key, shown, [], false, { id: root.id, stage, instructions: header }).catch(err => {
          if (!ended(job.status)) h.change(job, 'failed', errorText(err))
        })
      })
      this.check(run)
      if (!job.answer.trim() || job.answer === '세션에서 전체 결과를 확인하세요.') throw new Error(STAGES[stage] + ' 응답이 비어 있습니다.')
      return job.answer
    } catch (err) {
      if (!ended(job.status) || job.status === 'done') h.change(job, run.stopped ? 'canceled' : 'failed', errorText(err))
      throw err
    }
  }
  changed(job: Job) {
    const run = job.step && this.runs.get(job.group)
    if (!run) return
    const active = this.hooks.list().filter(j => j.group === job.group && j.step && !ended(j.status))
    run.root.status = active.some(j => j.status === 'waiting') ? 'waiting' : 'running'
    run.root.updated = this.hooks.now()
    if (!ended(job.status)) return
    if (job.status === 'done' && job.step && ['review', 'test'].includes(job.step.stage)) job.step.verdict = verdict(job.answer)
    const done = run.tasks.get(job.id)
    run.tasks.delete(job.id)
    done?.(job.status === 'done' ? undefined : job.error || '작업이 중단되었습니다.')
  }
  private async stop(run: Run) {
    if (run.stopped) return
    run.stopped = true
    run.abort.abort()
    const running = this.hooks.list().filter(j => j.group === run.root.id && j.step && !ended(j.status))
    await Promise.allSettled(running.map(async job => {
      const active = job.key && job.status !== 'starting'
      try { this.hooks.change(job, 'canceled', canceled) }
      finally { if (active && job.key) await this.hooks.manager.interrupt(job.key, true) }
    }))
  }
  async cancel(id: string) {
    const run = this.runs.get(id)
    if (run) await this.stop(run)
  }
}
