import { randomUUID } from 'node:crypto'
import { redactDiagnostic } from './redact'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { jsonRevision, saveJson } from './json-file'
import { MAX_INTERVAL_MINUTES, MIN_INTERVAL_MINUTES, nextRunAfter, TIME_OF_DAY } from '../shared/schedule'
import type { Repeat, Schedule, ScheduleInput } from '../shared/types'

export const PROMPT_LIMIT = 20_000
export const TICK_MS = 30_000
export const MISSED_ONCE = '앱이 꺼져 있던 동안이라 실행하지 못했습니다'
export const MISSED_REPEAT = '앱이 꺼져 있던 동안의 실행은 건너뛰었습니다'
export const SKIPPED_BUSY = '지난 실행이 아직 끝나지 않아 건너뛰었습니다'
export const SKIPPED_WORKSPACE = '폴더가 목록에 없어 건너뛰었습니다'
export const STARTED = '시작함'
export const PAST_TIME = '이미 지난 시각입니다'

export function isRepeat(v: unknown): v is Repeat {
  const r = v as Record<string, unknown> | null
  if (typeof r !== 'object' || r === null) return false
  if (r.kind === 'once') return typeof r.at === 'number' && Number.isFinite(r.at)
  if (r.kind === 'daily') return typeof r.time === 'string' && TIME_OF_DAY.test(r.time)
  if (r.kind === 'interval') return Number.isInteger(r.minutes) && (r.minutes as number) >= MIN_INTERVAL_MINUTES && (r.minutes as number) <= MAX_INTERVAL_MINUTES
  return false
}

// 화면에서 온 값은 믿지 않는다. 폴더가 등록된 것인지는 부르는 쪽이 본다
export function isScheduleInput(v: unknown, agents: string[]): v is ScheduleInput {
  const i = v as Record<string, unknown> | null
  return (
    typeof i === 'object' && i !== null &&
    typeof i.workspace === 'string' &&
    typeof i.agent === 'string' && agents.includes(i.agent) &&
    typeof i.prompt === 'string' && i.prompt.trim() !== '' && i.prompt.length <= PROMPT_LIMIT &&
    typeof i.worktree === 'boolean' &&
    isRepeat(i.repeat)
  )
}

const pick = (i: ScheduleInput): ScheduleInput => ({ workspace: i.workspace, agent: i.agent, prompt: i.prompt, repeat: i.repeat, worktree: i.worktree })

type RunResult = Pick<Schedule, 'lastRun' | 'lastResult'>
type Deps = {
  file: string
  agents: string[]
  now?: () => number
  workspaces: () => string[]
  fire: (s: Schedule) => Promise<string> // 새 세션을 열고 프롬프트를 보낸다. 세션 key를 돌려준다
  isActive: (key: string) => boolean
  emit: (list: Schedule[]) => void
  reportFailure?: (message: string) => void
}

// 앱이 켜져 있는 동안만 돈다. 30초마다 시계를 보므로, 잠자기에서 깨면 놓친 실행을 한 번만 늦게 한다
export class Scheduler {
  private deps: Deps
  private list: Schedule[] = []
  private revision: string | undefined = ''
  private dirty = false
  private damaged = false
  private unrecognized: unknown[] = []
  private lastKey = new Map<string, string>() // 예약별 마지막 실행의 세션. 아직 돌면 다음 실행을 건너뛴다
  private timer: ReturnType<typeof setInterval> | null = null
  private ticking = false
  private stopped = false
  private generation = 0
  private starting = new Map<string, Promise<RunResult>>()

  constructor(deps: Deps) {
    this.deps = deps
  }

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  // 앱이 꺼져 있던 동안의 실행은 몰아서 하지 않는다
  load(): void {
    this.generation++
    this.read(true)
  }

  private read(startup: boolean) {
    this.unrecognized = []
    this.revision = undefined
    this.dirty = false
    let raw: unknown[]
    try {
      this.revision = jsonRevision(this.deps.file)
      const list:unknown = this.revision ? JSON.parse(readFileSync(this.deps.file, 'utf8'))?.schedules : []
      if (!Array.isArray(list)) throw new Error()
      const ids = list.map(s => s?.id).filter(id => typeof id === 'string')
      if (new Set(ids).size !== ids.length) throw new Error()
      raw = list
      this.damaged = false
    } catch {
      // 손상됐거나 같은 id가 두 번 나온 파일은 실행하거나 빈 목록으로 덮지 않는다.
      this.list = []
      this.damaged = true
      this.deps.reportFailure?.('예약 파일을 읽지 못해 자동 실행을 멈췄습니다.')
      this.deps.emit(this.list)
      return
    }
    let changed = false
    const now = this.now()
    this.list = raw.flatMap((v): Schedule[] => {
      const s = v as Partial<Schedule>
      // 등록을 해제한 CLI의 예약도 본문을 보존한다. 알 수 없는 명령을 다시 실행하지 않는다.
      const missing = typeof s?.agent === 'string' && /^[a-z0-9-]{1,32}$/.test(s.agent) && !this.deps.agents.includes(s.agent)
      if (!isScheduleInput(v, missing ? [s.agent!] : this.deps.agents) || typeof s.id !== 'string' || !s.id.trim() || typeof s.enabled !== 'boolean') {
        this.unrecognized.push(v)
        return []
      }
      const base: Schedule = { ...pick(v), id: s.id, enabled: s.enabled, nextRun: typeof s.nextRun === 'number' ? s.nextRun : null, lastRun: typeof s.lastRun === 'number' ? s.lastRun : null, lastResult: typeof s.lastResult === 'string' ? redactDiagnostic(s.lastResult) : null }
      if (missing) {
        if (base.enabled || base.nextRun !== null) changed = true
        return [{ ...base, enabled:false, nextRun:null, lastResult:'이 CLI가 목록에서 제거되어 예약을 껐습니다.' }]
      }
      if (!startup || !base.enabled || base.nextRun === null || base.nextRun > now) return [base]
      changed = true
      const next = nextRunAfter(base.repeat, now)
      return [next === null ? { ...base, enabled: false, nextRun: null, lastResult: MISSED_ONCE } : { ...base, nextRun: next, lastResult: MISSED_REPEAT }]
    })
    if (changed) this.saveProgress()
    else this.deps.emit(this.list)
  }

  private refresh() {
    if (jsonRevision(this.deps.file) !== this.revision) this.read(false)
    if (this.damaged) throw new Error('예약 파일을 확인할 수 없어 기존 내용을 유지했습니다.')
  }

  pauseAgent(id: string) {
    // 하네스 변경 자체는 이미 저장됐다. 예약 문제는 별도로 남기고 해당 자동 실행은 계속 막는다.
    try { this.refresh() } catch {
      if (!this.damaged) this.deps.reportFailure?.('예약 파일을 확인하지 못했습니다.')
    }
    if (!this.list.some(s=>s.agent===id && s.enabled)) return
    this.list = this.list.map(s=>s.agent===id && s.enabled ? { ...s, enabled:false, nextRun:null, lastResult:'CLI 연결을 제거하여 예약을 껐습니다.' } : s)
    this.saveProgress()
  }

  all(): Schedule[] {
    return this.list
  }

  add(input: ScheduleInput): Schedule[] {
    this.refresh()
    const nextRun = nextRunAfter(input.repeat, this.now())
    if (nextRun === null) throw new Error(PAST_TIME)
    return this.save([...this.list, { ...pick(input), id: randomUUID(), enabled: true, nextRun, lastRun: null, lastResult: null }])
  }

  remove(id: string): Schedule[] {
    this.refresh()
    this.find(id)
    const saved = this.save(this.list.filter((s) => s.id !== id))
    this.lastKey.delete(id)
    return saved
  }

  setEnabled(id: string, enabled: boolean): Schedule[] {
    this.refresh()
    const s = this.find(id)
    const nextRun = enabled ? nextRunAfter(s.repeat, this.now()) : null
    if (enabled && nextRun === null) throw new Error(PAST_TIME)
    return this.save(this.list.map(row => row === s ? { ...s, enabled, nextRun } : row))
  }

  // 다음 예정 시각은 그대로 둔다
  async runNow(id: string): Promise<Schedule[]> {
    if (this.stopped) throw new Error('종료 중에는 예약을 실행할 수 없습니다.')
    this.refresh()
    const task = this.find(id)
    const result = await this.run(task)
    // 다른 실행이나 사용자가 이미 수정한 설정을 시작 전의 값으로 되돌리지 않는다.
    this.refresh()
    if (!this.list.includes(task)) return this.list
    this.replace({ ...task, ...result })
    this.saveProgress()
    return this.list
  }

  async tick(): Promise<void> {
    if (this.stopped || this.ticking) return // 워크트리를 만드는 동안 다음 틱이 같은 예약을 또 돌리지 않게 한다
    try { this.refresh() } catch { return }
    this.ticking = true
    const generation = this.generation
    try {
      if (this.dirty) this.saveProgress()
      const now = this.now()
      for (const s of this.list.filter((x) => x.enabled && x.nextRun !== null && x.nextRun <= now)) {
        if (generation !== this.generation) break
        // 앞 항목의 워크트리를 만드는 동안 중지·삭제되거나 다음 시각이 바뀔 수 있다.
        const due = () => this.list.find(x => x.id === s.id && x.enabled && x.nextRun === s.nextRun && isDeepStrictEqual(pick(x), pick(s)))
        if (!due()) continue
        const result = await this.run(s)
        try { this.refresh() } catch { return }
        if (generation !== this.generation) return
        const current = due()
        if (!current) continue
        const nextRun = nextRunAfter(s.repeat, Math.max(now, this.now()))
        this.replace({ ...current, ...result, nextRun, enabled: nextRun !== null })
        // 다음 세션 준비를 기다리는 동안 다른 창에서 목록을 저장해도 완료 항목이 되살아나지 않는다.
        this.saveProgress()
      }
    } finally {
      this.ticking = false
    }
  }

  start(): void {
    this.stopped = false
    this.timer ??= setInterval(() => void this.tick(), TICK_MS)
  }

  stop(): void {
    this.stopped = true
    this.generation++
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  // 새 세션의 키가 아직 없을 때도 같은 실행 요청은 하나만 전달한다.
  private run(s: Schedule): Promise<RunResult> {
    const pending = this.starting.get(s.id)
    if (pending) return pending
    const job = this.launch(s).finally(() => this.starting.delete(s.id))
    this.starting.set(s.id, job)
    return job
  }

  private async launch(s: Schedule): Promise<RunResult> {
    const now = this.now()
    if (!this.deps.workspaces().includes(s.workspace)) return { lastRun: s.lastRun, lastResult: SKIPPED_WORKSPACE }
    const prev = this.lastKey.get(s.id)
    if (prev && this.deps.isActive(prev)) return { lastRun: s.lastRun, lastResult: SKIPPED_BUSY }
    try {
      const key = await this.deps.fire(s)
      if (this.list.some(row => row.id === s.id)) this.lastKey.set(s.id, key)
      return { lastRun: now, lastResult: STARTED }
    } catch (err) {
      return { lastRun: now, lastResult: `실패: ${redactDiagnostic(err instanceof Error ? err.message : String(err))}` }
    }
  }

  private find(id: string): Schedule {
    const s = this.list.find((x) => x.id === id)
    if (!s) throw new Error('모르는 예약입니다')
    return s
  }

  private replace(next: Schedule): void {
    this.list = this.list.map((s) => (s.id === next.id ? next : s))
  }

  private saveProgress() {
    try { this.save() } catch {
      // 이미 시작한 요청은 저장 실패를 이유로 다시 보내지 않는다.
      if (!this.dirty) this.deps.reportFailure?.('예약 변경을 저장하지 못했습니다.')
      this.dirty = true
      this.deps.emit(this.list)
    }
  }

  private save(next = this.list): Schedule[] {
    if (this.damaged || jsonRevision(this.deps.file) !== this.revision) throw new Error('예약 파일이 변경되었습니다. 다시 확인하세요.')
    saveJson(this.deps.file, { schedules: [...next, ...this.unrecognized] })
    this.revision = jsonRevision(this.deps.file)
    this.dirty = false
    this.list = next
    this.deps.emit(this.list)
    return this.list
  }
}
