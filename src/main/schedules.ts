import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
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

type Deps = {
  file: string
  agents: string[]
  now?: () => number
  workspaces: () => string[]
  fire: (s: Schedule) => Promise<string> // 새 세션을 열고 프롬프트를 보낸다. 세션 key를 돌려준다
  isActive: (key: string) => boolean
  emit: (list: Schedule[]) => void
}

// 앱이 켜져 있는 동안만 돈다. 30초마다 시계를 보므로, 잠자기에서 깨면 놓친 실행을 한 번만 늦게 한다
export class Scheduler {
  private deps: Deps
  private list: Schedule[] = []
  private lastKey = new Map<string, string>() // 예약별 마지막 실행의 세션. 아직 돌면 다음 실행을 건너뛴다
  private timer: ReturnType<typeof setInterval> | null = null
  private ticking = false

  constructor(deps: Deps) {
    this.deps = deps
  }

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  // 앱이 꺼져 있던 동안의 실행은 몰아서 하지 않는다
  load(): void {
    let raw: unknown[] = []
    try {
      const list = (JSON.parse(readFileSync(this.deps.file, 'utf8')) as { schedules?: unknown }).schedules
      if (Array.isArray(list)) raw = list
    } catch {
      // 없거나 깨진 파일은 빈 목록
    }
    const now = this.now()
    this.list = raw.flatMap((v): Schedule[] => {
      const s = v as Partial<Schedule>
      // 등록을 해제한 CLI의 예약도 본문을 보존한다. 알 수 없는 명령을 다시 실행하지 않는다.
      const missing = typeof s?.agent === 'string' && /^[a-z0-9-]{1,32}$/.test(s.agent) && !this.deps.agents.includes(s.agent)
      if (!isScheduleInput(v, missing ? [s.agent!] : this.deps.agents) || typeof s.id !== 'string' || typeof s.enabled !== 'boolean') return []
      const base: Schedule = { ...pick(v), id: s.id, enabled: s.enabled, nextRun: typeof s.nextRun === 'number' ? s.nextRun : null, lastRun: typeof s.lastRun === 'number' ? s.lastRun : null, lastResult: typeof s.lastResult === 'string' ? s.lastResult : null }
      if (missing) return [{ ...base, enabled:false, nextRun:null, lastResult:'이 CLI가 목록에서 제거되어 예약을 껐습니다.' }]
      if (!base.enabled || base.nextRun === null || base.nextRun > now) return [base]
      const next = nextRunAfter(base.repeat, now)
      return [next === null ? { ...base, enabled: false, nextRun: null, lastResult: MISSED_ONCE } : { ...base, nextRun: next, lastResult: MISSED_REPEAT }]
    })
    this.save()
  }

  pauseAgent(id: string) {
    if (!this.list.some(s=>s.agent===id && s.enabled)) return
    this.list = this.list.map(s=>s.agent===id && s.enabled ? { ...s, enabled:false, nextRun:null, lastResult:'CLI 연결을 제거하여 예약을 껐습니다.' } : s)
    this.save()
  }

  all(): Schedule[] {
    return this.list
  }

  add(input: ScheduleInput): Schedule[] {
    const nextRun = nextRunAfter(input.repeat, this.now())
    if (nextRun === null) throw new Error(PAST_TIME)
    this.list = [...this.list, { ...pick(input), id: randomUUID(), enabled: true, nextRun, lastRun: null, lastResult: null }]
    return this.save()
  }

  remove(id: string): Schedule[] {
    this.find(id)
    this.list = this.list.filter((s) => s.id !== id)
    this.lastKey.delete(id)
    return this.save()
  }

  setEnabled(id: string, enabled: boolean): Schedule[] {
    const s = this.find(id)
    const nextRun = enabled ? nextRunAfter(s.repeat, this.now()) : null
    if (enabled && nextRun === null) throw new Error(PAST_TIME)
    this.replace({ ...s, enabled, nextRun })
    return this.save()
  }

  // 다음 예정 시각은 그대로 둔다
  async runNow(id: string): Promise<Schedule[]> {
    this.replace({ ...this.find(id), ...(await this.run(this.find(id))) })
    return this.save()
  }

  async tick(): Promise<void> {
    if (this.ticking) return // 워크트리를 만드는 동안 다음 틱이 같은 예약을 또 돌리지 않게 한다
    this.ticking = true
    try {
      const now = this.now()
      for (const s of this.list.filter((x) => x.enabled && x.nextRun !== null && x.nextRun <= now)) {
        const result = await this.run(s)
        const current = this.list.find((x) => x.id === s.id)
        if (!current) continue // 도는 동안 지웠다
        const nextRun = nextRunAfter(s.repeat, Math.max(now, this.now()))
        this.replace({ ...current, ...result, nextRun, enabled: current.enabled && nextRun !== null })
      }
    } finally {
      this.ticking = false
    }
    this.save()
  }

  start(): void {
    this.timer ??= setInterval(() => void this.tick(), TICK_MS)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private async run(s: Schedule): Promise<Pick<Schedule, 'lastRun' | 'lastResult'>> {
    const now = this.now()
    if (!this.deps.workspaces().includes(s.workspace)) return { lastRun: s.lastRun, lastResult: SKIPPED_WORKSPACE }
    const prev = this.lastKey.get(s.id)
    if (prev && this.deps.isActive(prev)) return { lastRun: s.lastRun, lastResult: SKIPPED_BUSY }
    try {
      this.lastKey.set(s.id, await this.deps.fire(s))
      return { lastRun: now, lastResult: STARTED }
    } catch (err) {
      return { lastRun: now, lastResult: `실패: ${err instanceof Error ? err.message : String(err)}` }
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

  private save(): Schedule[] {
    mkdirSync(dirname(this.deps.file), { recursive: true })
    writeFileSync(`${this.deps.file}.tmp`, JSON.stringify({ schedules: this.list }, null, 2))
    renameSync(`${this.deps.file}.tmp`, this.deps.file)
    this.deps.emit(this.list)
    return this.list
  }
}
