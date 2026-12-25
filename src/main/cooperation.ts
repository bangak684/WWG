import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { CLAUDE, type ModelChoice, type SessionView } from '../shared/types'
import { ended, OUTCOMES, STAGES, TEAM_LEVELS, teamLimit, teamSlots, type Job, type Role, type TeamInput, type TeamLevel, type TeamPlan, type TeamPlanInput, type TeamRouting, type TeamSlot } from '../shared/desk'
import { findModel } from '../shared/models'
import { inspectionOnly } from '../shared/team-intent'
import { mayDelegate } from '../shared/team-settings'
import type { TeamDecision } from './auto-lead'
import type { SessionManager } from './sessions'
import { runTeam, verdict, type StepRequest } from './team'
import { redactCredentials } from './redact'

// 사용자가 실제로 연 폴더끼리만 비교한다. macOS의 대소문자 차이와 별칭으로 중복 작업이 생기지 않게 한다.
function sameFolder(left: string, right: string) {
  if (left === right) return true
  try {
    const a = statSync(left,{ bigint:true })
    const b = statSync(right,{ bigint:true })
    return a.dev === b.dev && a.ino === b.ino
  } catch { return false }
}

type Crew = Record<'build' | 'review' | 'test', Role>
type Run = {
  root: Job; leader: SessionView; crew: Crew; routing?: TeamRouting; decision?: TeamDecision
  builders: Map<number, { view: SessionView; role: Role }>
  stopped: boolean; abort: AbortController; tasks: Map<string, (error?: string) => void>
  stopping?: Promise<void>; done?: Promise<void>
}
type Hooks = {
  manager: Pick<SessionManager, 'open' | 'send' | 'models' | 'setModel' | 'setEffort' | 'interrupt'> &
    Partial<Pick<SessionManager, 'teamView' | 'holdForTeam' | 'releaseTeam' | 'ask' | 'cliModels' | 'setProvider'>>
  now: () => number
  roles: () => Role[]
  agents: () => string[]
  agentNames?: () => Record<string, string>
  folders: () => string[]
  insert: (job: Job) => void
  list: () => Job[]
  change: (job: Job, status: Job['status'], reason?: string) => void
  opened: (view: SessionView) => void
  track: (job: Job, view: SessionView) => void
}
const errorText = (e: unknown) => e instanceof Error ? redactCredentials(e.message) : '협업을 진행할 수 없습니다.'
const canceled = '자동 협업을 취소했습니다.'
const SLOTS: TeamSlot[] = ['build', 'review', 'test']
const SLOT_LABEL: Record<TeamSlot, string> = { build: '구현', review: '코드 검토', test: '테스트' }
const MAX_INSTRUCTIONS = 4000
const MAX_NAME = 48

function parseJson(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim()
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('AI가 팀 구성을 JSON으로 답하지 않았습니다.')
  try {
    return JSON.parse(trimmed.slice(start, end + 1))
  } catch {
    throw new Error('AI가 팀 구성을 해석할 수 없는 형식으로 답했습니다.')
  }
}

function resolveModel(models: ModelChoice[], raw: string): string {
  if (!raw) return ''
  const hit = findModel(models, raw) ?? models.find((m) => m.displayName.toLowerCase() === raw.toLowerCase())
  return hit?.value ?? ''
}

// AI가 답한 팀 구성을 설치된 CLI와 모델 목록에 맞춰 검사하고 정리한다
export function normalizeTeamPlan(raw: unknown, opts: { agents: string[]; catalog: Record<string, ModelChoice[]> }): TeamPlan {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('AI가 팀 구성을 해석할 수 없는 형식으로 답했습니다.')
  const data = raw as Record<string, unknown>
  const pick = (slot: TeamSlot): Role => {
    const value = data[slot]
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${SLOT_LABEL[slot]} 역할이 빠졌습니다.`)
    const o = value as Record<string, unknown>
    const name = typeof o.name === 'string' ? o.name.trim() : ''
    const instructions = typeof o.instructions === 'string' ? o.instructions.trim() : ''
    const agent = typeof o.agent === 'string' ? o.agent.trim() : ''
    const rawModel = typeof o.model === 'string' ? o.model.trim() : ''
    const rawEffort = typeof o.effort === 'string' ? o.effort.trim() : ''
    if (!name || name.length > MAX_NAME) throw new Error(`${SLOT_LABEL[slot]} 역할 이름을 1~${MAX_NAME}자로 정하지 못했습니다.`)
    if (!instructions || instructions.length > MAX_INSTRUCTIONS) throw new Error(`${SLOT_LABEL[slot]} 역할 지침이 비었거나 너무 깁니다.`)
    if (!opts.agents.includes(agent)) throw new Error(`${SLOT_LABEL[slot]} 역할에 쓸 수 없는 CLI입니다: ${agent || '(없음)'}`)
    const models = opts.catalog[agent] ?? []
    const model = resolveModel(models, rawModel)
    if (rawModel && !model) throw new Error(`${SLOT_LABEL[slot]} 역할의 모델 '${rawModel}'을(를) ${agent}에서 찾지 못했습니다.`)
    const effortChoices = model ? findModel(models, model)?.effortChoices ?? [] : []
    const effort = effortChoices.some((c) => c.value === rawEffort) ? rawEffort : ''
    return { id: `ai-${slot}`, name, instructions, agent, model, effort }
  }
  const roles = { build: pick('build'), review: pick('review'), test: pick('test') }
  const summary = typeof data.summary === 'string' ? data.summary.trim().slice(0, 300) : ''
  const rawLimit = typeof data.limit === 'number' && Number.isFinite(data.limit) ? Math.round(data.limit) : 1
  return { summary, limit: Math.min(2, Math.max(0, rawLimit)), ...roles }
}

// 작업 목록을 재사용하되 시작·완료는 실제 세션 이벤트로 판단한다. 앱을 재실행해도 작업을 임의로 재전송하지 않는다.
export class Cooperation {
  private runs = new Map<string, Run>()
  constructor(private hooks: Hooks) {}
  get slots() { return [...this.runs.values()].reduce((sum, run) => sum + teamSlots(run.routing), 0) }
  inFolder(dir: string) { return [...this.runs.values()].some(r => sameFolder(r.leader.dir,dir)) }
  private available() { return this.hooks.agents() }
  private allowed(agent: string, model?: string | null) {
    if (!this.hooks.agents().includes(agent)) throw new Error('사용 가능한 CLI가 지정된 역할을 선택하세요.')
  }
  private leader(key: string) {
    const h = this.hooks
    const leader = h.manager.teamView?.(key)
    if (!leader || !h.folders().includes(leader.workspace ?? leader.dir) || leader.subagent) throw new Error('프로젝트의 메인 대화에서 시작하세요.')
    this.allowed(leader.agent, leader.model)
    return leader
  }
  private async modelCatalog(dir: string): Promise<Record<string, ModelChoice[]>> {
    const h = this.hooks
    const entries = await Promise.all(this.available().map(async (id) => {
      if (!h.manager.cliModels) return [id, [] as ModelChoice[]] as const
      try {
        return [id, await h.manager.cliModels(id, false, dir)] as const
      } catch {
        return [id, [] as ModelChoice[]] as const
      }
    }))
    return Object.fromEntries(entries)
  }
  private planPrompt(leader: SessionView, goal: string, catalog: Record<string, ModelChoice[]>, level: TeamLevel): string {
    const names = this.hooks.agentNames?.() ?? {}
    const lines = this.available().map((id) => {
      const models = catalog[id] ?? []
      const label = names[id] ? `${id} (${names[id]})` : id
      const items = models.slice(0, 30).map((m) => {
        const effort = m.effortChoices?.length ? `, effort: ${m.effortChoices.map((c) => c.value).join('|')}` : ''
        return `${m.value} (${m.displayName}${effort})`
      })
      return `- ${label}: ${items.length ? items.join('; ') : '모델 목록 없음 — model은 ""'}`
    })
    return [
      '당신은 WWG 자동 협업의 팀 구성 담당자입니다. 아래 목표를 가장 효과적으로 달성하도록 구현(build), 코드 검토(review), 테스트(test) 역할을 각각 누가 맡을지 정하세요.',
      '',
      `협업 수준: ${TEAM_LEVELS[level].name} — ${TEAM_LEVELS[level].summary}`,
      '',
      '규칙:',
      '- 세 역할은 서로 다른 CLI나 모델을 쓰도록 역할을 나누세요. 각 역할의 agent는 아래 CLI id 중 하나여야 합니다.',
      '- model은 그 CLI의 모델 목록에 있는 값(또는 표시 이름) 중 하나이거나, CLI 기본값을 쓰려면 빈 문자열 ""로 두세요.',
      '- effort는 고른 모델의 effort 선택지 중 하나이거나, 기본값이면 빈 문자열 ""로 두세요.',
      '- 각 역할에 이 프로젝트와 목표에 맞는 구체적인 지침(instructions)을 2~4문장으로 적으세요.',
      '- 역할 이름(name)은 짧은 한국어로 적으세요. 예: "백엔드 구현", "보안 검토".',
      level === 'quick' ? '- 빠름 수준에서는 limit을 0으로 두세요. 코드 검토 역할은 쓰이지 않지만 형식상 채워 주세요.'
        : level === 'thorough' ? '- 정밀 수준에서는 limit을 2로 두세요.'
          : '- 재수정 횟수(limit)는 0, 1, 2 중 목표의 난이도에 맞게 고르세요.',
      '- 답은 아래 JSON 형식 하나만 출력하세요. 설명, 코드 펜스, 도구 호출은 넣지 마세요.',
      '',
      '사용 가능한 CLI와 모델:',
      ...lines,
      '',
      `현재 메인 세션: agent=${leader.agent}, model=${leader.model ?? ''}, effort=${leader.effort ?? ''}${leader.worktree ? ', worktree=' + leader.worktree.branch : ''}`,
      `작업 폴더: ${leader.dir}`,
      '',
      '목표:',
      goal,
      '',
      'JSON:',
      '{"summary":"한 줄 요약","limit":1,"build":{"name":"역할 이름","instructions":"역할 지침","agent":"CLI id","model":"모델 값 또는 빈 문자열","effort":"강도 또는 빈 문자열"},"review":{"name":"...","instructions":"...","agent":"...","model":"...","effort":""},"test":{"name":"...","instructions":"...","agent":"...","model":"...","effort":""}}',
    ].join('\n')
  }
  // 협업을 시작하기 전에 메인 세션의 CLI로 AI가 역할과 모델을 제안한다
  async plan(input: TeamPlanInput): Promise<TeamPlan> {
    const h = this.hooks
    const leader = this.leader(input.key)
    if (!h.manager.ask) throw new Error('AI 팀 구성을 지원하지 않습니다.')
    const goal = input.prompt.trim()
    if (!goal) throw new Error('함께 해결할 일을 먼저 적어 주세요.')
    const level = input.level ?? 'standard'
    const dir = leader.workspace ?? leader.dir
    const catalog = await this.modelCatalog(dir)
    const prompt = this.planPrompt(leader, goal, catalog, level)
    const raw = await h.manager.ask(prompt, { dir: leader.dir, agent: leader.agent, model: leader.model, effort: leader.effort })
    const plan = normalizeTeamPlan(parseJson(raw), { agents: this.available(), catalog })
    return { ...plan, limit: teamLimit(level, plan.limit) }
  }
  private planRole(role: Role, slot: TeamSlot, id: string): Role {
    if (!role || role.id !== id || !/^[a-z0-9-]{1,64}$/.test(role.id)) throw new Error('역할을 다시 선택하세요.')
    if (!role.name.trim() || role.name.length > MAX_NAME) throw new Error('역할 이름을 확인하세요.')
    if (!role.instructions.trim() || role.instructions.length > MAX_INSTRUCTIONS) throw new Error('역할 지침을 확인하세요.')
    this.allowed(role.agent, role.model)
    return { ...role, name: role.name.trim(), instructions: role.instructions.trim() }
  }
  start(a: TeamInput, decision?: TeamDecision) {
    const h = this.hooks
    const leader = this.leader(a.key)
    if (!mayDelegate(leader)) throw new Error('계획 또는 읽기 전용 모드에서는 구현을 위임하지 않습니다.')
    const inspect = !!decision?.board.inspect || inspectionOnly(a.prompt)
    if (inspect && (!a.routing || (decision && !decision.board.inspect)))
      throw new Error('조사만 요청한 경우에는 구현 단계 없이 일반 대화나 팀 구성에서 시작하세요.')
    const pick = (id: string) => {
      const role = h.roles().find(r => r.id === id)
      if (!role) throw new Error('역할을 다시 선택하세요.')
      this.allowed(role.agent, role.model)
      return { ...role }
    }
    const crew: Crew = a.roles
      ? { build: this.planRole(a.roles.build, 'build', a.build), review: this.planRole(a.roles.review, 'review', a.review), test: this.planRole(a.roles.test, 'test', a.test) }
      : { build: pick(a.build), review: pick(a.review), test: pick(a.test) }
    if (new Set(SLOTS.map((slot) => crew[slot].id)).size !== 3) throw new Error('구현, 검토, 테스트에 서로 다른 역할을 선택하세요.')
    const routing = a.routing
    if (routing) {
      for (const role of [routing.heavy, routing.front, routing.writer, routing.advisor, routing.fallback]) {
        if (role) this.allowed(role.agent)
      }
    }
    for (const active of this.runs.values()) {
      if ((active.routing || routing) && sameFolder(active.leader.dir,leader.dir))
        throw new Error('이 작업 폴더에서 이미 협업 중입니다. 별도 워크트리에서 시작하세요.')
    }
    const level = routing ? (routing.advisor ? 'thorough' : 'standard') : a.level ?? 'standard'
    const limit = inspect ? 0 : teamLimit(level, a.limit)
    const now = h.now()
    const id = randomUUID()
    const root: Job = { id, group: id, dir: leader.workspace ?? leader.dir, key: leader.key, sessionId: leader.sessionId ?? undefined,
      source: 'app', created: now, updated: now, status: 'running', agent: leader.agent, model: leader.model ?? '', effort: leader.effort ?? '',
      prompt: a.prompt, roleName: routing ? '리드 + 팀' : '자동 협업', team: { stage: 'plan', round: 0, limit, level,
        ...(routing && { board: decision?.board ?? { parallel: routing.parallel, tasks: [], ...(inspect && { inspect:true }) } }), ...(decision && { decisionId: decision.id }) },
      worktree: !!leader.worktree, environment: '', files: [], artifacts: [], updates: [], answer: '', error: '' }
    const run: Run = { root, leader, crew, routing, decision, builders: new Map(), stopped: false, abort: new AbortController(), tasks: new Map() }
    h.manager.holdForTeam!(leader.key, id)
    this.runs.set(id, run)
    try { h.insert(root) } catch (err) {
      this.runs.delete(id)
      void h.manager.releaseTeam?.(id)
      throw err
    }
    run.done = this.perform(run).catch(err => console.error('WWG: 협업 종료 상태를 저장하지 못했습니다.', errorText(err)))
    return root
  }
  private async perform(run: Run) {
    const { root } = run
    const h = this.hooks
    let problem = ''
    let status: Job['status'] = 'done'
    let wake!: () => void
    const interrupted = new Promise<never>((_, reject) => { wake = () => reject(new Error(canceled)) })
    run.abort.signal.addEventListener('abort', wake, { once: true })
    try {
      const result = await Promise.race([interrupted, runTeam(root.prompt, root.team!.limit, step => this.step(run, step), root.team!.level,
        run.routing && { dir: run.leader.dir, parallel: run.routing.parallel, planned: run.decision?.board, publish: board => {
          this.check(run)
          root.team!.board = board
          h.change(root, root.status)
        } })])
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
      run.abort.signal.removeEventListener('abort', wake)
      const success = root.team!.board?.inspect ? '조사와 근거 교차 검토를 마쳤습니다.' :
        root.team!.level === 'quick' ? '테스트를 통과했습니다.' : '검토와 테스트를 통과했습니다.'
      try { await h.manager.releaseTeam?.(root.id, undefined, { status, text: problem || success }) }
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
  private role(run: Run, { stage, taskId }: StepRequest) {
    if (stage === 'plan' || stage === 'report') return undefined
    if (stage === 'check') return run.routing?.advisor ?? run.crew.review
    if (stage === 'fix') return run.builders.get(taskId ?? 0)?.role ?? run.crew.build
    if (taskId && run.routing) {
      const kind = run.root.team?.board?.tasks.find(t => t.id === taskId)?.kind
      if (!kind) throw new Error('리드가 배정한 작업을 찾지 못했습니다.')
      return kind === 'worker' ? run.crew.build : run.routing[kind]
    }
    if (stage === 'inspect') throw new Error('조사 담당 범위를 찾지 못했습니다.')
    return run.crew[stage]
  }
  private async step(run: Run, step: StepRequest) {
    const role = this.role(run, step)
    try {
      return await this.attempt(run, step, role)
    } catch (err) {
      const back = run.routing?.fallback
      // 사용자가 선택한 워커 대체 경로로만 한 번 재시도한다. 리드와 검증 판정은 바꾸지 않는다.
      if (!back || !step.taskId || !role || run.stopped || (back.agent === role.agent && back.model === role.model) ||
          !/\b429\b|rate[ _-]?limit|quota exceeded|usage limit|(?:hit|reached) (?:your |the )?(?:weekly |daily )?limit|한도(?:에)? (?:초과|도달)|사용량 제한/i.test(errorText(err))) throw err
      return this.attempt(run, { ...step, fallback: true,
        instructions: step.instructions + (step.stage === 'inspect' ? '\n\n이전 조사자가 사용 한도에 도달했습니다. 직접 근거를 확인하세요.' :
          '\n\n이전 담당자가 사용 한도에 도달했습니다. 이미 변경한 파일을 먼저 확인하고, 남은 작업만 이어서 처리하세요.') },
        { ...role, ...back })
    }
  }
  private async attempt(run: Run, step: StepRequest, role?: Role) {
    this.check(run)
    const { root, leader } = run
    const h = this.hooks
    const { stage, round } = step
    const assignment = root.team?.board?.tasks.find(t => t.id === step.taskId)
    const agent = role?.agent ?? leader.agent
    const instructions = (root.team!.board?.inspect || stage === 'inspect') && role
      ? '담당 범위의 자료를 읽고 근거를 정리하세요. 구현하거나 변경하지 마세요.' : role?.instructions
    this.allowed(agent, role?.model ?? leader.model)
    const now = h.now()
    const job: Job = { id: randomUUID(), group: root.id, dir: root.dir, source: 'app', created: now, updated: now,
      status: 'starting', agent, model: role?.model ?? leader.model ?? '', effort: role?.effort ?? leader.effort ?? '',
      prompt: root.prompt, worktree: !!leader.worktree, environment: '', files: [], artifacts: [], updates: [], answer: '', error: '',
      step: { stage, round, ...(step.taskId && { taskId: step.taskId }), ...(step.fallback && { fallback: true }) },
      role: role?.id, roleName: role?.name ?? (run.routing ? '리드' : '메인 에이전트'), roleInstructions: instructions }
    root.updated = now
    root.team!.stage = stage === 'test' ? 'review' : stage
    root.team!.round = round
    h.insert(job)
    try {
      let view = leader
      if (role) {
        if (stage === 'fix' && !step.fallback) {
          const builder = run.builders.get(step.taskId ?? 0)
          if (!builder) throw new Error('구현 세션을 찾지 못했습니다.')
          view = builder.view
        } else {
          view = await h.manager.open(root.dir, null, agent, {
            delegated: true, ...(leader.worktree ? { worktreeOf: leader.key } : {}),
            ...((stage === 'review' || stage === 'check' || stage === 'inspect') && { reviewOnly: true }),
          })
          try {
            this.check(run)
            if (view.dir !== leader.dir) throw new Error('작업 폴더가 달라 협업을 중단했습니다.')
            if (agent === CLAUDE && leader.agent === agent && leader.provider && leader.provider !== view.provider) {
              if (!h.manager.setProvider) throw new Error('리드와 같은 Claude 계정을 사용할 수 없습니다.')
              h.manager.setProvider(view.key, leader.provider)
            }
            h.manager.holdForTeam!(view.key, root.id)
          } catch (err) {
            // 열기가 늦게 끝나거나 인계에 실패한 세션은 아직 팀 목록에서 찾을 수 없다.
            await h.manager.releaseTeam?.(root.id, view.key)
            throw err
          }
          job.key = view.key
          h.opened(view)
          if (stage === 'build' || stage === 'fix') run.builders.set(step.taskId ?? 0, { view, role })
          await h.manager.models(view.key)
          this.check(run)
          if (job.model && view.model !== job.model) await h.manager.setModel(view.key, job.model)
          this.check(run)
          if (job.effort && view.effort !== job.effort) await h.manager.setEffort(view.key, job.effort)
        }
      } else await h.manager.models(view.key)
      this.check(run)
      job.key = view.key
      job.sessionId = view.sessionId ?? undefined
      if (!role) root.sessionId = job.sessionId
      const header = role ? ['담당 역할 · ' + role.name, instructions, step.instructions].join('\n\n') : step.instructions
      const shown = stage === 'report' ? '' : assignment ? '[' + role!.name + ' · #' + assignment.id + '] ' + assignment.title +
        (stage === 'fix' ? ' · 재수정 ' + round + '회차' : stage === 'inspect' && !root.team!.board?.inspect ? ' · 수정 범위 확인' : '') + '\n' + assignment.task :
        stage === 'fix' ? '검토 의견 반영 · ' + round + '회차' :
        stage === 'check' && role ? '[' + role.name + ' · 계획 검토] ' + root.prompt :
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
  private stop(run: Run) {
    // 취소 버튼과 실행 루프가 동일한 중단 처리를 기다려야 폴더를 조기에 해제하지 않는다.
    return run.stopping ??= this.stopActive(run)
  }
  private async stopActive(run: Run) {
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
    if (!run) return
    await this.stop(run)
    await run.done
  }
}
