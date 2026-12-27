// CLI별 구독 한도. 각 CLI가 자기 로그인으로 조회해 알려 주는 값을 한 모양으로 맞춘다(WWG는 로그인 정보를 읽지 않는다)
export type LimitWindow = { label: string; leftPercent: number; resetsAt: number | null } // 남은 퍼센트와 다시 차는 때
export type Parsed = { balances?: { currency: string; amount: string }[]; enabled?: boolean; plan: string | null; windows: LimitWindow[]; note: string | null } // note: 한도를 보일 수 없는 까닭
export type CliLimits = { id: string; name: string } & Parsed

export const UNREADABLE = '한도 정보를 읽지 못했습니다.'
const none = (note: string): Parsed => ({ plan: null, windows: [], note })

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : null)
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const left = (used: number) => Math.round(Math.min(100, Math.max(0, 100 - used)))
const time = (v: unknown): number | null => {
  const ms = typeof v === 'string' ? Date.parse(v) : NaN
  return Number.isFinite(ms) ? ms : null
}

// Claude Code: SDK의 /usage 자료. utilization은 쓴 퍼센트다. 실험 단계의 모양이라 아는 칸만 조심해서 읽는다
export function claudeLimits(raw: unknown): Parsed {
  const r = obj(raw)
  if (!r || r.error) return none(UNREADABLE)
  if (r.rate_limits_available === false) return none('구독 한도가 적용되지 않는 로그인입니다(API 키 등).')
  const limits = obj(r.rate_limits)
  if (r.rate_limits_available !== true || !limits) return none(UNREADABLE)
  const windows: LimitWindow[] = []
  const add = (label: string, used: unknown, resets: unknown) => {
    if (typeof used === 'number' && Number.isFinite(used)) windows.push({ label, leftPercent: left(used), resetsAt: time(resets) })
  }
  for (const [key, label] of [['five_hour', '5시간'], ['seven_day', '주간'], ['seven_day_opus', '주간 · Opus'], ['seven_day_sonnet', '주간 · Sonnet']] as const) {
    const w = obj(limits[key])
    if (w) add(label, w.utilization, w.resets_at)
  }
  // 모델별 주간 한도
  for (const item of Array.isArray(limits.limits) ? limits.limits : []) {
    const l = obj(item)
    const model = str(obj(obj(l?.scope)?.model)?.display_name)
    if (l && l.kind === 'weekly_scoped' && model && !windows.some((w) => w.label === `주간 · ${model}`)) add(`주간 · ${model}`, l.percent, l.resets_at)
  }
  return { plan: str(r.subscription_type), windows, note: windows.length ? null : '한도 정보가 없습니다.' }
}

function windowLabel(mins: unknown) {
  if (typeof mins !== 'number' || !Number.isSafeInteger(mins) || mins <= 0) return '한도'
  return mins === 300 ? '5시간' : mins === 10_080 ? '주간' : mins % 1440 === 0 ? `${mins / 1440}일` : `${mins}분`
}

// Codex: app-server의 account/rateLimits/read 응답. usedPercent는 쓴 퍼센트, resetsAt은 초 단위다
export function codexLimits(raw: unknown): Parsed {
  const root = obj(raw)
  if (root?.error) return none(UNREADABLE)
  const groups = obj(root?.rateLimitsByLimitId)
  const codex = obj(groups?.codex)
  const main = codex ?? obj(root?.rateLimits)
  const primaryId = codex ? 'codex' : main?.limitId ?? 'codex'
  if (!main && !groups) return none(UNREADABLE)
  const windows: LimitWindow[] = []
  function read(snapshot: Obj, prefix: string) {
    for (const item of [snapshot.primary, snapshot.secondary]) {
      const w = obj(item)
      if (typeof w?.usedPercent !== 'number' || !Number.isFinite(w.usedPercent)) continue
      windows.push({ label: prefix + windowLabel(w.windowDurationMins), leftPercent: left(w.usedPercent),
        resetsAt: typeof w.resetsAt === 'number' && w.resetsAt > 0 && w.resetsAt <= 8.64e12 ? w.resetsAt * 1000 : null })
    }
  }
  if (main) read(main, '')
  for (const [id, value] of Object.entries(groups ?? {})) {
    const snap = obj(value)
    if (snap && id !== primaryId) read(snap, (str(snap.limitName) ?? id) + ' · ')
  }
  return { plan: str(main?.planType), windows, note: windows.length ? null : '한도 정보가 없습니다.' }
}

export function goLimits(raw: unknown): Parsed {
  const usage = obj(obj(raw)?.usage)
  const windows: LimitWindow[] = []
  for (const [key, label] of [['rolling','5시간'],['weekly','주간'],['monthly','월간']]) {
    const w = obj(usage?.[key])
    if (typeof w?.percent === 'number' && Number.isFinite(w.percent)) windows.push({
      label, leftPercent: w.status === 'rate-limited' ? 0 : left(w.percent), resetsAt: time(w.resetsAt),
    })
  }
  return windows.length ? { plan: null, windows, note: null } : none(UNREADABLE)
}

export function deepseekBalance(raw: unknown): Parsed {
  const infos = obj(raw)?.balance_infos
  const balances = (Array.isArray(infos) ? infos : []).flatMap(item => {
    const row = obj(item)
    const currency = str(row?.currency)
    const amount = str(row?.total_balance)
    return currency && /^(USD|CNY)$/.test(currency) && amount && /^-?[0-9]+([.][0-9]+)?$/.test(amount) ? [{ currency, amount }] : []
  })
  return balances.length ? { plan: 'API 잔액', windows: [], balances, note: obj(raw)?.is_available === false ? '현재 결제할 수 없는 계정입니다.' : null } : none(UNREADABLE)
}

// Antigravity: `agy usage --json`. remaining_fraction은 남은 비율(0~1)이다
export function agyLimits(raw: unknown): Parsed {
  const response = obj(raw)
  if (response?.error || response?.status === 'ERROR') return none(UNREADABLE)
  const groups = obj(obj(response?.command)?.data)?.groups
  if (!Array.isArray(groups)) return none(UNREADABLE)
  const windows = groups.flatMap((g): LimitWindow[] => {
    const group = obj(g)
    const buckets = Array.isArray(group?.buckets) ? group.buckets : []
    return buckets.flatMap((b): LimitWindow[] => {
      const bucket = obj(b)
      if (!bucket || typeof bucket.remaining_fraction !== 'number' || !Number.isFinite(bucket.remaining_fraction)) return []
      const span = bucket.window === 'weekly' ? '주간' : bucket.window === '5h' ? '5시간' : (str(bucket.name) ?? '한도')
      return [{ label: `${str(group?.name) ?? '모델'} · ${span}`, leftPercent: left(100 - bucket.remaining_fraction * 100), resetsAt: time(bucket.reset_time) }]
    })
  })
  return { plan: null, windows, note: windows.length ? null : '한도 정보가 없습니다.' }
}

// Muse Code: `muse usage --json`.
// shortcut: 구독 한도가 있는 계정의 allowance 모양은 본 적이 없어 읽지 않는다, 그런 계정에서 모양을 확인하면 채운다
export function museLimits(raw: unknown): Parsed {
  const r = obj(raw)
  if (!r || r.error || !('allowance' in r)) return none(UNREADABLE)
  return none(r.allowance === null ? '구독 한도가 없습니다.' : '이 계정의 한도 모양은 아직 읽지 못합니다. 터미널에서 muse usage로 확인하세요.')
}

// 다시 차는 때까지 남은 시간을 짧게
export function inTime(then: number, now: number): string {
  const min = Math.floor((then - now) / 60_000)
  if (min < 1) return '곧'
  if (min < 60) return `${min}분 뒤`
  return min < 60 * 24 ? `${Math.floor(min / 60)}시간 뒤` : `${Math.floor(min / (60 * 24))}일 뒤`
}
