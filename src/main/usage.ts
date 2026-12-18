import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { addUsage, dayKey, NO_USAGE, usageDelta, type Usage, type UsageReport, type UsageRow } from '../shared/usage'

// 이어 한 ACP 세션은 토큰만 이번 실행에서 새로 센다
export type UsageRecord = { sessionId: string; workspace: string; provider: string; total: Usage; fresh: boolean | 'tokens'; now: number }
export type UsageStore = { record(r: UsageRecord): void; of(sessionId: string): Usage | null; report(now: number, detail?: boolean): UsageReport; importSteps(id: string, dir: string, steps: Step[]): Usage | null }

type Days = Record<string, Record<string, Record<string, Usage>>> // 날짜 → 폴더 → 프로바이더
export type Step = { seq: number; time: number; provider: string; usage: Usage }
type Data = { days: Days; sessions: Record<string, Usage>; cursors: Record<string, number> }

const KEEP_DAYS = 62 // 오늘과 이번 달만 보여 준다
const KEEP_SESSIONS = 500

const isUsage = (v: unknown): v is Usage => {
  const u = v as Usage | null
  return typeof u === 'object' && u !== null && (u.costUsd === null || Number.isFinite(u.costUsd)) && Number.isFinite(u.inputTokens) && Number.isFinite(u.outputTokens)
}
const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function read(file: string): Data {
  const data: Data = { days: {}, sessions: {}, cursors: {} }
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { days?: unknown; sessions?: unknown; cursors?: unknown }
    if (isMap(raw.days)) {
      for (const [day, folders] of Object.entries(raw.days)) {
        if (!isMap(folders)) continue
        for (const [folder, providers] of Object.entries(folders)) {
          if (!isMap(providers)) continue
          for (const [provider, usage] of Object.entries(providers)) if (isUsage(usage)) ((data.days[day] ??= {})[folder] ??= {})[provider] = usage
        }
      }
    }
    if (isMap(raw.cursors)) for (const [id, seq] of Object.entries(raw.cursors)) {
      if (typeof seq === 'number' && Number.isSafeInteger(seq)) data.cursors[id] = seq
    }
    if (isMap(raw.sessions)) for (const [id, usage] of Object.entries(raw.sessions)) if (isUsage(usage)) data.sessions[id] = usage
  } catch {
    // 없거나 깨진 파일은 빈 상태로 시작한다
  }
  return data
}

// 파일 내용: {"days": {"2026-12-13": {"/폴더": {"login": {...}}}}, "sessions": {"<세션 id>": {...}}}
export function createUsageStore(file: string): UsageStore {
  let data: Data | null = null
  const all = () => (data ??= read(file))
  const save = () => {
    const d = all()
    const days = Object.keys(d.days).sort()
    for (const old of days.slice(0, Math.max(0, days.length - KEEP_DAYS))) delete d.days[old]
    const ids = Object.keys(d.sessions) // 다시 기록한 세션은 맨 뒤로 가므로 앞쪽이 오래된 것이다
    // Native sessions need their cursor and total together, including after a restart.
    const legacy = ids.filter(id => d.cursors[id] === undefined)
    for (const old of legacy.slice(0, Math.max(0, legacy.length - KEEP_SESSIONS))) delete d.sessions[old]
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(`${file}.tmp`, JSON.stringify(d))
    renameSync(`${file}.tmp`, file)
  }
  return {
    importSteps(id, dir, steps) {
      const d = all()
      // Never overlay a legacy ACP total whose date breakdown cannot be recovered.
      if (d.sessions[id] && d.cursors[id] === undefined && (d.sessions[id].inputTokens || d.sessions[id].outputTokens)) return null
      let total = d.sessions[id] ?? NO_USAGE
      let changed = false
      for (const step of steps) {
        if (step.seq <= (d.cursors[id] ?? -1)) continue
        d.cursors[id] = step.seq
        total = addUsage(total, step.usage)
        const day = ((d.days[dayKey(step.time)] ??= {})[dir] ??= {})
        day[step.provider] = addUsage(day[step.provider] ?? NO_USAGE, step.usage)
        changed = true
      }
      if (changed) {
        delete d.sessions[id]
        d.sessions[id] = total
        save()
      }
      return d.sessions[id] ?? null
    },
    record({ sessionId, workspace, provider, total, fresh, now }) {
      const d = all()
      const prev = d.sessions[sessionId]
      // shortcut: 저장된 기준이 없으면 이어 한 첫 차례의 비용은 빠진다, CLI가 전송 전 누적 비용을 알려 주면 그 차이부터 센다
      const spent = prev ? usageDelta(prev, total) : fresh === 'tokens' ? { ...total, costUsd: total.costUsd === 0 ? 0 : null } : fresh ? total : NO_USAGE
      delete d.sessions[sessionId]
      d.sessions[sessionId] = total
      if ((spent.costUsd ?? 0) > 0 || spent.inputTokens > 0 || spent.outputTokens > 0) {
        const slot = ((d.days[dayKey(now)] ??= {})[workspace] ??= {})
        slot[provider] = addUsage(slot[provider] ?? NO_USAGE, spent)
      }
      save()
    },
    of: (sessionId) => all().sessions[sessionId] ?? null,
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
