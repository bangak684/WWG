import { readFileSync } from 'node:fs'
import { jsonRevision, saveJson } from './json-file'
import { addUsage, dayKey, NO_USAGE, usageDelta, type Usage, type UsageReport, type UsageRow } from '../shared/usage'

// 이어 한 ACP 세션은 토큰만 이번 실행에서 새로 센다
export type UsageRecord = { sessionId: string; workspace: string; provider: string; total: Usage; fresh: boolean | 'tokens'; now: number }
export type UsageStore = {
  record(r: UsageRecord): void
  of(sessionId: string, nativeOnly?: boolean): Usage | null
  report(now: number, detail?: boolean): UsageReport
  canResumeSteps(id: string, seq: number): boolean
  importSteps(id: string, dir: string, steps: Step[]): Usage | null
}

type Days = Record<string, Record<string, Record<string, Usage>>> // 날짜 → 폴더 → 프로바이더
export type Step = { seq: number; time: number; provider: string; usage: Usage }
type Data = { days: Days; sessions: Record<string, Usage>; cursors: Record<string, number> }

const KEEP_DAYS = 62 // 오늘과 이번 달만 보여 준다
const KEEP_SESSIONS = 500

const isUsage = (v: unknown): v is Usage => {
  const u = v as Usage | null
  return typeof u === 'object' && u !== null && (u.costUsd === null || (Number.isFinite(u.costUsd) && u.costUsd >= 0)) &&
    Number.isSafeInteger(u.inputTokens) && u.inputTokens >= 0 && Number.isSafeInteger(u.outputTokens) && u.outputTokens >= 0 &&
    Number.isSafeInteger(u.inputTokens + u.outputTokens)
}
const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

// 날짜별로 나눌 수 없는 기존 ACP 누적값 위에 원본 사용량을 다시 더하지 않는다.
const legacyTokens = (d: Data, id: string) => d.cursors[id] === undefined && !!(d.sessions[id]?.inputTokens || d.sessions[id]?.outputTokens)
const empty = (): Data => ({ days:Object.create(null), sessions:Object.create(null), cursors:Object.create(null) })

function read(file: string): Data {
  const data = empty()
  const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
  if (!isMap(raw) || ['days','sessions','cursors'].some(key => key in raw && !isMap(raw[key]))) {
    throw new SyntaxError('사용량 파일 형식을 확인할 수 없습니다.')
  }
  if (isMap(raw.days)) {
    for (const [day, folders] of Object.entries(raw.days)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !isMap(folders)) continue
      for (const [folder, providers] of Object.entries(folders)) {
        if (!isMap(providers)) continue
        for (const [provider, usage] of Object.entries(providers)) {
          if (isUsage(usage)) ((data.days[day] ??= Object.create(null))[folder] ??= Object.create(null))[provider] = usage
        }
      }
    }
  }
  if (isMap(raw.cursors)) for (const [id, seq] of Object.entries(raw.cursors)) {
    if (typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0) data.cursors[id] = seq
  }
  if (isMap(raw.sessions)) for (const [id, usage] of Object.entries(raw.sessions)) if (isUsage(usage)) data.sessions[id] = usage
  return data
}

// 파일 내용: {"days": {"2026-12-13": {"/폴더": {"login": {...}}}}, "sessions": {"<세션 id>": {...}}}
export function createUsageStore(file: string): UsageStore {
  let data = empty()
  let revision: string | undefined
  const unreadable = '사용량 파일을 읽을 수 없어 기존 기록을 유지했습니다.'
  let invalid: string | undefined
  const all = (writing = false) => {
    let current: string | undefined
    try {
      current = jsonRevision(file)
      if (current !== revision && current !== invalid) {
        data = current ? read(file) : empty()
        revision = current
        invalid = undefined
      }
    } catch (error) {
      // 목록 조회 중 동일한 손상 파일은 한 번만 해석한다. 일시적인 읽기 실패는 다음 조회에서 재시도한다.
      invalid = error instanceof SyntaxError ? current : undefined
      revision = undefined
    }
    // 읽기에는 마지막 정상값을 쓰되 손상된 파일을 다음 저장으로 덮지 않는다.
    if (writing && revision === undefined) throw new Error(unreadable)
    return data
  }
  const save = (d: Data) => {
    const days = Object.keys(d.days).sort()
    for (const old of days.slice(0, Math.max(0, days.length - KEEP_DAYS))) delete d.days[old]
    const ids = Object.keys(d.sessions) // 다시 기록한 세션은 맨 뒤로 가므로 앞쪽이 오래된 것이다
    // Native sessions need their cursor and total together, including after a restart.
    const legacy = ids.filter(id => d.cursors[id] === undefined)
    for (const old of legacy.slice(0, Math.max(0, legacy.length - KEEP_SESSIONS))) delete d.sessions[old]
    try {
      if (revision === undefined || jsonRevision(file) !== revision) throw new Error(unreadable)
      saveJson(file, d, true)
      revision = jsonRevision(file)
    } catch (error) {
      // 저장되지 않은 커서를 다음 읽기의 기준으로 쓰지 않는다.
      data = empty()
      revision = undefined
      throw error
    }
  }
  return {
    canResumeSteps(id, seq) {
      if (seq <= 0) return true
      const d = all()
      return revision !== undefined && (legacyTokens(d, id) || (d.cursors[id] ?? -1) >= seq)
    },
    importSteps(id, dir, steps) {
      const d = all(true)
      if (legacyTokens(d, id)) return null
      let total = d.sessions[id] ?? NO_USAGE
      let changed = false
      for (const step of steps) {
        if (!Number.isSafeInteger(step.seq) || step.seq <= (d.cursors[id] ?? -1) || !isUsage(step.usage) ||
            !Number.isSafeInteger(step.time) || step.time < 0 || step.time > 8.64e15) continue
        d.cursors[id] = step.seq
        total = addUsage(total, step.usage)
        const day = ((d.days[dayKey(step.time)] ??= Object.create(null))[dir] ??= Object.create(null))
        day[step.provider] = addUsage(day[step.provider] ?? NO_USAGE, step.usage)
        changed = true
      }
      if (changed) {
        delete d.sessions[id]
        d.sessions[id] = total
        save(d)
      }
      return d.sessions[id] ?? null
    },
    record({ sessionId, workspace, provider, total, fresh, now }) {
      if (!isUsage(total) || !Number.isFinite(now) || now < 0 || now > 8.64e15) return
      const d = all(true)
      // 원본 계측으로 전환한 뒤 일시적인 조회 실패로 들어온 ACP 누적값은
      // 이미 반영한 단계와 구분할 수 없다. 다음 원본 프레임에서 한 번만 센다.
      if (provider === 'deepseek' && Object.hasOwn(d.cursors, sessionId)) return
      const prev = d.sessions[sessionId]
      // shortcut: 저장된 기준이 없으면 이어 한 첫 차례의 비용은 빠진다, CLI가 전송 전 누적 비용을 알려 주면 그 차이부터 센다
      const spent = prev ? usageDelta(prev, total) : fresh === 'tokens' ? { ...total, costUsd: total.costUsd === 0 ? 0 : null } : fresh ? total : NO_USAGE
      delete d.sessions[sessionId]
      d.sessions[sessionId] = total
      if ((spent.costUsd ?? 0) > 0 || spent.inputTokens > 0 || spent.outputTokens > 0) {
        const slot = ((d.days[dayKey(now)] ??= Object.create(null))[workspace] ??= Object.create(null))
        slot[provider] = addUsage(slot[provider] ?? NO_USAGE, spent)
      }
      save(d)
    },
    of(sessionId, nativeOnly = false) {
      const d = all()
      return nativeOnly && !Object.hasOwn(d.cursors, sessionId) ? null : d.sessions[sessionId] ?? null
    },
    report(now, detail) {
      const days = new Map<string, Usage>()
      const breakdown = new Map<string, Record<string, Usage>>()
      const today = dayKey(now)
      const month = today.slice(0, 7)
      const folders = new Map<string, UsageRow>()
      const providers = new Map<string, UsageRow>()
      const add = (map: Map<string, UsageRow>, id: string, day: string, usage: Usage) => {
        const row = map.get(id) ?? { id, today: NO_USAGE, month: NO_USAGE }
        map.set(id, { id, today: day === today ? addUsage(row.today, usage) : row.today, month: addUsage(row.month, usage) })
      }
      for (const [day, byFolder] of Object.entries(all().days)) {
        if (!detail && !day.startsWith(month)) continue
        for (const [folder, byProvider] of Object.entries(byFolder)) {
          for (const [provider, usage] of Object.entries(byProvider)) {
            if (detail) {
              days.set(day, addUsage(days.get(day) ?? NO_USAGE, usage))
              const byCli = breakdown.get(day) ?? Object.create(null)
              byCli[provider] = addUsage(byCli[provider] ?? NO_USAGE, usage)
              breakdown.set(day, byCli)
            }
            if (!day.startsWith(month)) continue
            add(folders, folder, day, usage)
            add(providers, provider, day, usage)
          }
        }
      }
      const sorted = (map: Map<string, UsageRow>) => [...map.values()].sort((a, b) => (b.month.costUsd ?? 0) - (a.month.costUsd ?? 0) || a.id.localeCompare(b.id))
      return { folders: sorted(folders), providers: sorted(providers), ...(detail && {
        days: [...days].sort(([a],[b]) => b.localeCompare(a)).map(([id,total]) => ({ id, total, byProvider: breakdown.get(id)! })),
      }) }
    },
  }
}
