import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { DESKTOP, ended, receiver, MAX_JOBS, MAX_WORKERS, teamSlots, type Job, type Update, type Receiver, type Role, type TeamPlan } from '../shared/desk'
import { CLAUDE, type SessionView, type WwgEvent } from '../shared/types'
import { cliCause } from '../shared/diagnostics'
import { followupPause } from './followups'
import { hasLiveSubagents } from '../shared/tasks'
import { IMAGE, RATIOS, RATIO_NAMES, type GenerationRequest } from '../shared/image-generation'
import { IMAGE_LIMIT, MAX_IMAGE_BYTES } from '../shared/attachments'
import { PREVIEW_LIMIT } from '../shared/pictures'
import { imageType, type ImageGenerator } from './codex-images'
import { Cooperation } from './cooperation'
import { roleKey, rolePlan } from './team-settings'
import { teamMeter } from '../shared/team-activity'
import { redactDiagnostic } from './redact'
import { DeskFiles } from './desk-files'
import { DeskHistory, type DeskData } from './desk-history'
import { loadJson, saveJson } from './json-file'
import type { TeamDecision } from './auto-lead'
import type { SessionManager } from './sessions'

const name = z.string().trim().max(180).regex(/^[^\0\r\n]*$/)
// CLI ID에는 @를 쓸 수 없다. 예약된 수신처 중 현재 지원하는 것만 허용한다.
const cliId = (id: unknown) => typeof id === 'string' && /^[a-z0-9-]+$/.test(id)
export const jobRows = z.array(z.object({
  role: z.string().max(64).optional(), prompt: z.string().trim().min(1).max(32000), model: name, effort: name.max(32), agent: name.min(1).refine((id) => receiver(id) || cliId(id)),
  environment: name, files: z.array(z.string().uuid()).max(6), worktree: z.boolean(),
})).min(1).max(MAX_JOBS)
const teamLevel = z.enum(['quick', 'standard', 'thorough'])
export const teamRequest = z.strictObject({
  type: z.literal('team'), key: z.string().min(1).max(2048), prompt: z.string().trim().min(1).max(16000),
  build: roleKey, review: roleKey, test: roleKey, limit: z.number().int().min(0).max(2),
  level: teamLevel.optional(),
  roles: z.strictObject({ build: rolePlan, review: rolePlan, test: rolePlan }).optional(),
  routing: z.strictObject({
    parallel: z.number().int().min(1).max(MAX_WORKERS),
    front: rolePlan, heavy: rolePlan, writer: rolePlan, advisor: rolePlan.optional(),
    fallback: rolePlan.pick({ agent: true, model: true, effort: true }).optional(),
  }).optional(),
})
export const teamPlanRequest = z.strictObject({ key: z.string().min(1).max(2048), prompt: z.string().trim().min(1).max(16000), level: teamLevel.optional() })
export const roleList = z.array(rolePlan).max(32).refine((rows) => new Set(rows.map((r) => r.id)).size === rows.length &&
  new Set(rows.map((r) => r.name.toLowerCase())).size === rows.length)
function presetRoles(agent: string): Role[] {
  return [
    ['plan', '설계', '요구사항과 기존 구조를 확인하고 변경 범위, 의존성, 검증 방법을 정리하세요. 파일은 수정하지 마세요.'],
    ['build', '구현', '맡은 범위의 코드를 구현하고 관련 테스트를 실행하세요. 다른 작업자의 변경은 보존하고 수정 파일과 결과를 보고하세요.'],
    ['review', '코드 검토', '변경 사항을 검토해 결함과 회귀 위험을 우선순위, 파일 위치, 재현 방법과 함께 보고하세요. 파일은 수정하지 마세요.'],
    ['qa', '테스트', '정상 동작과 경계 조건을 검증하고 통과 여부, 재현 절차, 미검증 범위를 구분해 보고하세요.'],
  ].map(([id, name, instructions]) => ({ id, name, instructions, agent, model: '', effort: '' }))
}
const DAY = 86400000
type Deps = {
  generateImage?: ImageGenerator
  root: string; manager: Pick<SessionManager, 'open' | 'models' | 'setModel' | 'setEffort' | 'send' | 'interrupt'> &
    Partial<Pick<SessionManager, 'teamView' | 'holdForTeam' | 'releaseTeam' | 'openTeamMember'>>
  agents: () => string[]; folders: () => string[]; emit: (e: WwgEvent) => void
  agentNames?: () => Record<string, string> // CLI id별 표시 이름. AI 팀 구성 안내에 쓴다
  notify: () => void; now?: () => number
}
const message = (err: unknown) => err instanceof Error ? err.message : String(err)

export class Desk {
  readonly files: DeskFiles
  private data: DeskData
  private history: DeskHistory
  private now: () => number
  private live = new Map<string, { job: Job; view: SessionView; pending: string[]; finished: boolean; first?: number }>()
  private waiters = new Set<() => void>()
  roles: Role[]
  private lastSeen = 0
  private images = new Map<string, AbortController>()
  readonly cooperation: Cooperation
  private opening = Promise.resolve()
  constructor(private deps: Deps) {
    this.now = deps.now ?? Date.now
    this.files = new DeskFiles(join(deps.root, 'files'))
    this.cooperation = new Cooperation({
      manager: deps.manager, now: this.now, roles: () => this.roles, agents: deps.agents, folders: deps.folders,
      agentNames: deps.agentNames ?? (() => ({})),
      change: (j, status, reason) => this.change(j, status, reason),
      opened: (view) => deps.emit({ type: 'opened', view }),
      track: (job, view) => this.live.set(view.key, { job, view, pending: [], finished: false, first: view.entries.length }),
      list: () => this.jobs,
      insert: job => {
        const at = job.step ? this.data.jobs.findLastIndex(j => j.group === job.group) + 1 : 0
        this.data.jobs.splice(at, 0, job)
        try { this.persist(job,true) } catch (err) { this.data.jobs.splice(at, 1); throw err }
      },
    })
    const available = deps.agents()
    this.roles = loadJson(join(deps.root, 'roles.json'), (v): v is Role[] => roleList.safeParse(v).success,
      presetRoles(available.includes('codex') ? 'codex' : available[0] ?? 'codex'))
    this.history = new DeskHistory(deps.root)
    this.data = this.history.load()
    for (const j of this.jobs) {
      delete j.key
      if (!receiver(j.agent) && !ended(j.status)) {
        j.status = 'failed'
        j.error = '앱이 종료되어 실행을 중단했습니다. 작업을 다시 준비하세요.'
      }
    }
    this.sweep()
  }
  // 종료된 연결의 원본 기록과 첨부는 보존하되 실행, 수신, 만료 정리 대상에서는 제외한다.
  get jobs() {
    return this.data.jobs.filter((j) => j.source === 'app'
      ? j.agent === IMAGE || receiver(j.agent) || cliId(j.agent)
      : j.source === 'desktop' && cliId(j.agent))
  }
  get active() { return this.jobs.filter((j) => !j.team && !j.step && !ended(j.status)).length + this.cooperation.slots }
  teamMembers(workspace: string, agent: string) {
    const members = new Set<string>()
    for (const j of this.data.jobs) {
      if (j.step && j.role && j.source === 'app' && j.dir === workspace && j.agent === agent && j.sessionId)
        members.add(j.sessionId)
    }
    return members
  }
  canDelegate(view: SessionView, parallel: number) {
    return this.deps.folders().includes(view.workspace ?? view.dir) && this.deps.agents().includes(view.agent) &&
      !this.live.has(view.key) && this.active + Math.max(2, parallel) <= MAX_JOBS && !this.cooperation.inFolder(view.dir)
  }
  collaborate(raw: unknown, decision?: TeamDecision) {
    const req = teamRequest.safeParse(raw)
    if (!req.success) throw new Error('목표와 세 역할, 재수정 횟수를 확인하세요.')
    const slots = teamSlots(req.data.routing)
    if (this.active + slots > MAX_JOBS) throw new Error(`협업에 필요한 ${slots}자리가 비면 시작할 수 있습니다.`)
    return this.cooperation.start(req.data, decision)
  }
  // 협업 전에 AI가 역할과 모델을 제안한다
  async planTeam(raw: unknown): Promise<TeamPlan> {
    const req = teamPlanRequest.safeParse(raw)
    if (!req.success) throw new Error('목표를 확인해 주세요.')
    return this.cooperation.plan(req.data)
  }
  saveRoles(raw: unknown) {
    const v = roleList.safeParse(raw)
    if (!v.success) throw new Error('역할 이름과 지침을 입력하고 중복 이름을 확인하세요.')
    for (const role of v.data) {
      if (!this.deps.agents().includes(role.agent) && !this.roles.some((r) => r.id === role.id && r.agent === role.agent))
        throw new Error('사용 가능한 CLI를 선택하세요.')
    }
    saveJson(join(this.deps.root, 'roles.json'), v.data)
    this.roles = v.data
    this.deps.notify()
  }
  targets() { return { agents: this.deps.agents(), folders: this.deps.folders() } }
  get lastDesktopPoll() { return this.lastSeen }
  get imageCount() { return this.images.size }
  stopImages() {
    if (!this.images.size) return
    for (const [id, task] of this.images) {
      task.abort()
      const job = this.get(id)
      job.status = 'canceled'
      job.updated = this.now()
    }
    this.images.clear()
    try { this.history.save(this.data) } catch (err) { console.error('WWG: 이미지 작업 종료 상태 저장 실패', err) }
  }
  get desktopRunning() { return this.jobs.some((j) => j.agent === DESKTOP && j.status === 'running') }
  private persist(changed?: Job, insert = false) {
    this.history.save(this.data,changed,insert)
    this.deps.notify()
    this.wake()
  }
  wake() { for (const done of [...this.waiters]) done() }
  async waitForJobs(jobs: Job[], seconds: number, signal: AbortSignal) {
    if (seconds <= 0 || jobs.every((j) => ended(j.status)) || jobs.some((j) => j.status === 'waiting')) return
    const stamp = () => jobs.map((j) => [j.status, j.updated, j.updates.length, j.artifacts.length].join('/')).join(',')
    const before = stamp()
    if (!signal.aborted) await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        this.waiters.delete(check)
        signal.removeEventListener('abort', done)
        resolve()
      }
      const check = () => { if (stamp() !== before) done() }
      const timer = setTimeout(done, Math.min(seconds, 25) * 1000)
      this.waiters.add(check)
      signal.addEventListener('abort', done, { once: true })
    })
    if (signal.aborted) throw new Error('연결 종료')
  }
  private log(job: Job, kind: Update['kind'], text: string) {
    job.updated = this.now()
    job.updates.push({ kind, text: text.slice(0, 4000), at: job.updated })
    if (job.updates.length > 60) job.updates.shift()
  }
  private change(job: Job, status: Job['status'], error = '') {
    job.updated = this.now()
    job.status = status
    job.error = redactDiagnostic(error)
    if (ended(status) && job.key) {
      const record = this.live.get(job.key)
      if (record?.job === job) {
        if (job.step?.turnId && job.step.turnId === record.view.turnId) job.step.meter = teamMeter(record.view)
        this.live.delete(job.key)
      }
    }
    if (job.step) this.cooperation.changed(job)
    this.persist(job)
  }
  get(id: string) {
    const j = this.jobs.find((j) => j.id === id)
    if (!j) throw new Error('작업을 찾지 못했습니다.')
    return j
  }
  async openTeamMember(id: string) {
    const j = this.get(id)
    if (!j.role || !j.step || j.source !== 'app' || !j.sessionId || !this.deps.manager.openTeamMember ||
        !this.deps.folders().includes(j.dir) || !this.deps.agents().includes(j.agent)) {
      throw new Error('이전 담당자 세션을 열 수 없습니다. 팀 카드의 담당자별 결과에서 답변을 확인하세요.')
    }
    // 화면은 작업 번호만 보낸다. 저장된 역할의 CLI·폴더·세션이 모두 일치할 때만 연다.
    return this.deps.manager.openTeamMember(j.dir, j.sessionId, j.agent, j.worktree)
  }
  inbox(id: string) {
    const j = this.get(id)
    if (j.agent !== DESKTOP) throw new Error('이 연결의 작업이 아닙니다.')
    return j
  }
  remove(id: string) {
    const j = this.get(id)
    if (!ended(j.status)) throw new Error('실행 중인 작업입니다.')
    if (j.step && this.jobs.some(r => r.team && r.group === j.group && !ended(r.status))) throw new Error('자동 협업이 끝난 후 삭제하세요.')
    const removed = new Set(j.team ? this.jobs.filter(r => r.group === id).map(r => r.id) : [id])
    const next = { ...this.data, jobs:this.data.jobs.filter(job => !removed.has(job.id)),
      events:this.data.events.filter(e => !removed.has(e.task_id)) }
    // 디스크가 읽기 전용이거나 가득 차서 저장에 실패해도 원래 레코드와 첨부는 남겨 둔다.
    this.history.save(next,j)
    this.data = next
    this.deps.notify()
    this.wake()
    for (const key of removed) this.files.remove(key)
  }
  sweep() {
    for (const job of this.jobs) {
      const age = this.now() - job.updated
      if (ended(job.status) && age > 30 * DAY && !job.step) this.remove(job.id)
      else if (receiver(job.agent) && job.status === 'running' && age > 600000) {
        this.change(job, 'stale', '10분간 진행 소식이 없습니다.')
      }
    }
  }
  chat(agent: Receiver, thread: string | undefined, text: string, files: string[], uploads: { name: string; bytes: Uint8Array }[] = []) {
    if (files.length + uploads.length > 6) throw new Error('첨부는 6개까지 가능합니다.')
    if (!receiver(agent)) throw new Error('수신처를 선택하세요.')
    const previous = thread && this.jobs.find((j) => (j.thread ?? j.id) === thread)
    if (thread && (!previous || previous.agent !== agent || !ended(previous.status)))
      throw new Error('대화의 수신처 또는 처리 상태가 바뀌었습니다.')
    return this.dispatch('', [{ agent, prompt: text, files, model: '', effort: '', worktree: false, environment: '' }],
      'app', [uploads.map((u) => ({ name: u.name, data: Buffer.isBuffer(u.bytes) ? u.bytes : Buffer.from(u.bytes) }))], thread || randomUUID())[0]
  }
  // 이미지 요청은 사용자 화면 전용이다. 원격 수신·위임 대기열에는 넣지 않는다.
  generate(input: GenerationRequest) {
    const generate = this.deps.generateImage
    const prompt = input.prompt.trim()
    if (!generate) throw new Error('이미지 생성 연결을 확인하세요.')
    if (!prompt || prompt.length > 32000 || !RATIOS.includes(input.ratio)) throw new Error('이미지 설명과 비율을 확인하세요.')
    if (this.active >= MAX_JOBS) throw new Error('진행 중인 작업이 많습니다. 다른 작업이 끝난 뒤 다시 시도하세요.')
    const previous = input.thread && this.jobs.find((j) => j.thread === input.thread)
    if (input.thread && (!previous || previous.agent !== IMAGE || !ended(previous.status))) throw new Error('이미지 대화가 없거나 생성 중입니다.')
    const ref = input.reference
    let reference: Buffer | undefined
    if (ref && 'job' in ref) {
      const src = this.get(ref.job)
      const file = src.artifacts.find((f) => f.id === ref.file)
      if (!file || !input.thread || src.agent !== IMAGE || src.thread !== input.thread || src.status !== 'done')
        throw new Error('이 대화의 결과 이미지를 선택하세요.')
      reference = this.files.bytes(src.id, file, PREVIEW_LIMIT)
    } else if (ref) {
      if (ref.bytes.byteLength > MAX_IMAGE_BYTES) throw new Error('참고 이미지는 ' + IMAGE_LIMIT + '까지 가능합니다.')
      reference = Buffer.from(ref.bytes)
    }
    if (reference) imageType(reference)
    const now = this.now()
    const job: Job = { id: randomUUID(), group: randomUUID(), source: 'app', thread: input.thread ?? randomUUID(),
      created: now, updated: now, status: 'starting', agent: IMAGE, prompt, model: 'GPT 이미지', environment: RATIO_NAMES[input.ratio],
      effort: '', dir: '', worktree: false, files: [], artifacts: [], updates: [], error: '', answer: '' }
    const controller = new AbortController()
    try {
      if (reference) {
        const ext = imageType(reference).slice(6).replace('jpeg', 'jpg')
        job.files.push(this.files.put(job.id, '참고 이미지.' + ext, reference, PREVIEW_LIMIT))
      }
      this.images.set(job.id, controller)
      this.data.jobs.unshift(job)
      this.persist()
    } catch (err) {
      this.images.delete(job.id)
      this.data.jobs = this.data.jobs.filter((j) => j !== job)
      this.files.remove(job.id)
      throw err
    }
    void this.runImage(job, generate, controller, { prompt, ratio: input.ratio, reference })
    return job
  }
  private async runImage(job: Job, generate: ImageGenerator, controller: AbortController, input: Parameters<ImageGenerator>[0]) {
    const active = () => !controller.signal.aborted && !ended(job.status)
    try {
      const data = await generate(input, controller.signal, () => {
        if (active()) this.change(job, 'running')
      }, (usage) => {
        if (!active()) return
        job.imageUsage = usage
        this.deps.notify()
      })
      if (!active()) return
      const ext = imageType(data).slice(6).replace('jpeg', 'jpg')
      const name = 'WWG-' + job.id.slice(0, 8) + '.' + ext
      job.artifacts.push(this.files.put(job.id, name, data, PREVIEW_LIMIT))
      job.answer = '이미지를 만들었습니다.'
      this.images.delete(job.id)
      this.change(job, 'done')
    } catch (error) {
      this.images.delete(job.id)
      if (active()) this.fail(job, error)
    }
  }
  private recent(job: Job) {
    if (!job.thread) return {}
    const messages: { role: string; text: string }[] = []
    let left = 24000
    for (const j of this.jobs) {
      if (!left) break
      if ((j.thread ?? j.id) !== job.thread || j.id === job.id || j.agent !== job.agent || j.status !== 'done') continue
      const turn = [{ role: 'user', text: j.prompt }, ...j.updates.filter((u) => ['answer','extra','question'].includes(u.kind))
        .map((u) => ({ role: u.kind === 'question' ? 'assistant' : 'user', text: u.text })), { role: 'assistant', text: j.answer }]
      for (const m of turn.reverse()) {
        if (!left) break
        const text = m.text.slice(-left)
        messages.unshift({ role: m.role, text })
        left -= text.length
      }
    }
    return { conversation_id: job.thread, recent_messages: messages }
  }
  dispatch(dir: string, raw: unknown, source: Job['source'] = 'app', uploads?: { name: string; data: Buffer }[][], thread?: string) {
    const rows = jobRows.safeParse(raw)
    if (!rows.success) throw new Error('각 작업에 지시를 입력하세요. 한 번에 최대 6개까지 보낼 수 있습니다.')
    if (thread && (source !== 'app' || rows.data.length !== 1 || !receiver(rows.data[0].agent))) throw new Error('대화 요청 오류')
    if (source !== 'app' && source !== 'desktop') throw new Error('잘못된 작업 출처입니다.')
    if (!thread && !this.deps.folders().includes(dir)) throw new Error('등록된 프로젝트를 선택하세요.')
    if (this.active + rows.data.length > MAX_JOBS) throw new Error('진행 및 대기 중인 작업을 합쳐 최대 6개입니다.')
    const group = randomUUID()
    const created = this.now()
    const jobs: Job[] = []
    try {
      for (const [index, input] of rows.data.entries()) {
        const role = input.role ? this.roles.find((r) => r.id === input.role) : undefined
        if (input.role && (!role || role.agent !== input.agent || role.model !== input.model || role.effort !== input.effort))
          throw new Error('역할 설정이 바뀌었습니다. 역할을 다시 선택하세요.')
        if (source === 'desktop' && receiver(input.agent) ||
          !receiver(input.agent) && !this.deps.agents().includes(input.agent)) throw new Error('사용할 수 없는 CLI입니다.')
        if (source !== 'app' && input.files.length) throw new Error('첨부 요청 오류')
        const job: Job = { ...input, id: randomUUID(), group, dir, source, thread, created, updated: created,
          ...(role && { roleName: role.name, roleInstructions: role.instructions }),
          status: receiver(input.agent) ? 'queued' : 'starting', files: [], artifacts: [], updates: [], error: '', answer: '' }
        jobs.push(job)
        job.files = this.files.attach(job.id, input.files)
        for (const file of uploads?.[index] ?? []) job.files.push(this.files.put(job.id, file.name, file.data))
      }
      this.data.jobs.unshift(...jobs)
      this.persist()
    } catch (error) {
      this.data.jobs = this.data.jobs.filter((j) => j.group !== group)
      for (const j of jobs) this.files.remove(j.id)
      throw error
    }
    for (const job of jobs) if (!receiver(job.agent)) {
      // git 워크트리 생성만 직렬화하고 요청은 독립적으로 실행한다.
      this.opening = this.opening.then(async () => {
        if (ended(job.status)) return
        const view = await this.deps.manager.open(dir, null, job.agent, { worktree: job.worktree, ...(job.role || source === 'desktop' ? { delegated: true } : {}) })
        job.key = view.key
        this.deps.emit({ type: 'opened', view })
        if (ended(job.status)) return
        this.live.set(view.key, { job, view, pending: [], finished: false })
        void this.start(job, view).catch((e) => this.fail(job, e))
      }).catch((e) => this.fail(job, e))
    }
    return jobs
  }
  private fail(job: Job, err: unknown) {
    if (!ended(job.status)) this.change(job, 'failed', message(err))
  }
  private async start(job: Job, view: SessionView) {
    const m = this.deps.manager
    if (job.agent !== CLAUDE || job.effort) await m.models(view.key)
    if (ended(job.status)) return
    if (job.model) await m.setModel(view.key, job.model)
    if (ended(job.status)) return
    if (job.effort) await m.setEffort(view.key, job.effort)
    if (ended(job.status)) return
    const role = job.roleName ? ['담당 역할 · ' + job.roleName, job.roleInstructions, '맡은 작업'] : []
    const prompt = [...role, job.prompt, ...job.files.map((f) => '첨부 파일 ' + this.files.path(job.id, f)),
      '전달할 결과 파일이 있으면 이 폴더에도 복사하세요. ' + this.files.output(job.id)].join('\n\n')
    this.change(job, 'running')
    await m.send(view.key, prompt)
  }
  result(key: string, error?: string) {
    const current = this.live.get(key)
    if (!current) return
    if (error) {
      const cause = cliCause(error)
      // 사용자가 별도로 대기시킨 지시만 계속한다. 앞선 요청이나 협업 단계는 재실행하지 않는다.
      if (!current.pending.length || current.job.step || current.job.team || current.view.state === 'error' ||
          followupPause(cause) || cause === 'stopped' || error === '작업을 중단했습니다.') {
        return this.fail(current.job, error)
      }
      this.log(current.job, 'progress', '앞선 요청에서 오류가 발생해 대기 중인 추가 지시를 이어서 처리합니다.')
    }
    current.finished = true
    this.localState(key)
  }
  observe(event: WwgEvent) {
    if (!('key' in event) || !this.live.has(event.key)) return
    const { job } = this.live.get(event.key)!
    if (event.type === 'gone') this.fail(job, '세션이 닫혔습니다.')
    if (event.type === 'patch' && event.patch.turnId && job.step) job.step.turnId = event.patch.turnId
    if (event.type === 'patch' && (event.patch.state || event.patch.tasks || 'subagents' in event.patch || event.patch.sessionId || event.patch.model || event.patch.changingMode === false)) this.localState(event.key)
    if (event.type === 'ops') for (const op of event.ops) {
      if (op.op !== 'add') continue
      if (op.entry.kind === 'tool') this.log(job, 'progress', op.entry.name + ' 실행')
      if (op.entry.kind === 'assistant' && op.entry.text) this.log(job, 'progress', op.entry.text.slice(0, 240))
    }
  }
  private localState(key: string) {
    const current = this.live.get(key)
    if (!current) return
    const { job, view } = current
    if (view.sessionId) job.sessionId = view.sessionId
    if (view.model) job.usedModel = view.model
    if (view.effort) job.usedEffort = view.effort
    if (view.state === 'error') return this.fail(job, view.entries.findLast((e) => e.kind === 'error')?.text ?? '세션 오류')
    if (job.status === 'starting') return
    if (view.state === 'requires_action') {
      if (job.status !== 'waiting') this.change(job, 'waiting')
      return
    }
    if (job.status === 'waiting') this.change(job, 'running')
    if (view.state !== 'idle' || view.changingMode || !current.finished || view.tasks.some((t) => t.status === 'running') || hasLiveSubagents(view)) return
    const more = current.pending.splice(0)
    if (more.length) {
      current.finished = false
      current.first = view.entries.length
      void this.deps.manager.send(key, more.join('\n\n')).catch((e) => this.fail(job, e))
      return
    }
    const last = view.entries.findLastIndex((e) => e.kind === 'user' || e.kind === 'tool')
    const replies = view.entries.slice(Math.max(current.first ?? 0, last + 1)).flatMap((e) => e.kind === 'assistant' && e.text ? [e.text] : [])
    job.answer = replies.join('\n\n').slice(0, 120000) || '세션에서 전체 결과를 확인하세요.'
    try { job.artifacts = this.files.collect(job.id) } catch { this.log(job, 'progress', '파일은 세션에서 확인하세요.') }
    this.change(job, 'done')
  }
  async control(id: string, kind: 'answer' | 'extra' | 'cancel', text = '') {
    const job = this.get(id)
    if (ended(job.status)) throw new Error('이미 끝난 작업입니다.')
    if (job.team || job.step) {
      if (kind !== 'cancel') throw new Error('자동 협업이 끝난 뒤 메인 대화에서 이어서 요청하세요.')
      return this.cooperation.cancel(job.group)
    }
    if (job.agent === IMAGE) {
      if (kind !== 'cancel') throw new Error('이미지 생성이 끝난 뒤 새 요청을 보내세요.')
      this.images.get(job.id)?.abort()
      this.images.delete(job.id)
      this.change(job, 'canceled')
      return
    }
    if (kind !== 'cancel' && (!text.trim() || text.length > 4000)) throw new Error('1~4000자로 입력하세요.')
    if (kind === 'answer' && (job.status !== 'waiting' || !receiver(job.agent))) throw new Error('답변할 질문이 없습니다.')
    if (receiver(job.agent)) {
      if (job.status === 'queued' && kind === 'extra' && !job.thread) job.prompt += '\n\n' + text
      else if (job.status !== 'queued') this.data.events.push({ id: randomUUID(), task_id: id, kind, text })
      if (kind === 'answer') job.status = 'running'
    } else if (kind === 'extra') {
      const run = job.key && this.live.get(job.key)
      if (!run) throw new Error('세션을 준비하고 있습니다.')
      run.pending.push(text)
    }
    this.log(job, kind, text)
    if (kind !== 'cancel') return this.persist()
    this.change(job, 'canceled')
    if (job.key) await this.deps.manager.interrupt(job.key)
  }
  async poll(seconds: number, ack: string[], signal?: AbortSignal) {
    this.lastSeen = this.now()
    const owns = (e: DeskData['events'][number]) => this.data.jobs.some((j) =>
      j.id === e.task_id && j.source === 'app' && j.agent === DESKTOP)
    if (ack.length) {
      this.data.events = this.data.events.filter((e) => !owns(e) || !ack.includes(e.id))
      this.persist()
    }
    const ready = () => this.jobs.some((j) => j.status === 'queued' && j.agent === DESKTOP) || this.data.events.some(owns)
    if (!ready() && seconds > 0 && !signal?.aborted) await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        this.waiters.delete(done)
        signal?.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, Math.min(25, seconds) * 1000)
      this.waiters.add(done)
      signal?.addEventListener('abort', done, { once: true })
    })
    if (signal?.aborted) throw new Error('연결 종료')
    const jobs = this.jobs.filter((j) => j.agent === DESKTOP && j.status === 'queued')
    for (const job of jobs) {
      job.status = 'running'
      job.updated = this.now()
    }
    if (jobs.length) this.persist()
    return { new_tasks: jobs.map((j) => ({ task_id: j.id, batch_id: j.group, role: j.roleName, role_instructions: j.roleInstructions, ...this.recent(j), prompt: j.thread ? [j.prompt, ...j.updates.filter((u) => u.kind === 'extra').map((u) => u.text)].join('\n\n') : j.prompt, model: j.model || 'auto', reasoning_effort: j.effort || 'auto',
      environment: j.environment || 'auto', attached_files: j.files })), control_events: this.data.events.filter(owns) }
  }
  report(id: string, kind: 'progress' | 'question' | 'reply' | 'error', text: string, model?: string, effort?: string) {
    const job = this.inbox(id)
    if (job.status !== 'running') throw new Error('진행 중인 작업에서만 보고할 수 있습니다.')
    if (model) job.usedModel = model
    if (effort) job.usedEffort = effort
    if (kind === 'reply') {
      job.answer = text
      this.change(job, 'done')
    } else if (kind === 'error') this.change(job, 'failed', text)
    else {
      this.log(job, kind, text)
      this.change(job, kind === 'question' ? 'waiting' : 'running')
    }
  }
  upload(id: string, name: string, data: Buffer) {
    const job = this.inbox(id)
    if (job.status !== 'running' || job.artifacts.length >= 6) throw new Error('진행 중인 작업에 파일을 6개까지 올릴 수 있습니다.')
    const file = this.files.put(job.id, name, data)
    job.artifacts.push(file)
    this.change(job, 'running')
    return file
  }
}
