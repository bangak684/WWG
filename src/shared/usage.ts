// CLI가 알려 준 API 기준 예상 금액이다. 무료(0)와 미제공(null)을 구분한다
export type Usage = { costUsd: number | null; inputTokens: number; outputTokens: number }
export type UsageRow = { id: string; today: Usage; month: Usage }
// 폴더별, 프로바이더별 합계. 이번 달에 많이 쓴 순서다
export type UsageReport = { folders: UsageRow[]; providers: UsageRow[]
  days?: { id: string; total: Usage; byProvider: Record<string, Usage> }[]
  sessions?: { id: string; title: string; agent: string; total: Usage | null }[]
  incomplete?: number
}
export type Price = { input: number; output: number }
export function estimate(u: Usage, price?: Price): number | null {
  if (!price || ![price.input, price.output].every(v => Number.isFinite(v) && v >= 0)) return null
  return (u.inputTokens * price.input + u.outputTokens * price.output) / 1_000_000
}

export const NO_USAGE: Usage = { costUsd: null, inputTokens: 0, outputTokens: 0 }
const valid = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
const count = (v: unknown): v is number => valid(v) && Number.isSafeInteger(v)

// 캐시를 읽고 쓴 토큰도 입력으로 센다
export function usageOfResult(msg: { total_cost_usd?: unknown; modelUsage?: unknown }): Usage | null {
  const costUsd = valid(msg.total_cost_usd) ? msg.total_cost_usd : null
  const models = typeof msg.modelUsage === 'object' && msg.modelUsage !== null && !Array.isArray(msg.modelUsage)
    ? Object.values(msg.modelUsage) as Array<Record<string, unknown> | null> : []
  let inputTokens = 0
  let outputTokens = 0
  let hasTokens = false
  for (const m of models) {
    for (const n of [m?.inputTokens, m?.cacheReadInputTokens, m?.cacheCreationInputTokens]) {
      if (!count(n)) continue
      inputTokens += n
      hasTokens = true
    }
    if (count(m?.outputTokens)) {
      outputTokens += m.outputTokens
      hasTokens = true
    }
  }
  if (!hasTokens || !count(inputTokens + outputTokens)) return costUsd === null ? null : { ...NO_USAGE, costUsd }
  return { costUsd, inputTokens, outputTokens }
}

export function addUsage(a: Usage, b: Usage): Usage {
  const costUsd = a.costUsd === null ? b.costUsd : b.costUsd === null ? a.costUsd : a.costUsd + b.costUsd
  const inputTokens = a.inputTokens + b.inputTokens, outputTokens = a.outputTokens + b.outputTokens
  if (!count(inputTokens + outputTokens) || (costUsd !== null && !valid(costUsd))) return a
  return { costUsd, inputTokens, outputTokens }
}

// shortcut: 재시작 후 첫 누적 비용이 직전 이상이면 이어진 것으로 본다, CLI가 초기화 여부를 알려 주면 그 신호를 쓴다
export function usageDelta(prev: Usage, next: Usage): Usage {
  const delta = (a: number, b: number) => b < a ? b : b - a
  return {
    costUsd: next.costUsd === null ? null : delta(prev.costUsd ?? 0, next.costUsd),
    inputTokens: delta(prev.inputTokens, next.inputTokens),
    outputTokens: delta(prev.outputTokens, next.outputTokens),
  }
}

// 왼쪽 목록에 한 줄로 보일 전체 합계
export function totalOf(report: UsageReport): { today: Usage; month: Usage } {
  return { today: report.folders.reduce((sum, r) => addUsage(sum, r.today), NO_USAGE), month: report.folders.reduce((sum, r) => addUsage(sum, r.month), NO_USAGE) }
}

const pad = (n: number) => String(n).padStart(2, '0')

export function dayKey(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function formatCost(usd: number | null): string {
  if (usd === null) return '미제공'
  return usd > 0 && usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`
}

export function formatTotalCost(u: Usage): string {
  return formatCost(u.inputTokens || u.outputTokens ? u.costUsd : (u.costUsd ?? 0))
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)
}
