// 세션이 쓴 비용과 토큰. SDK가 알려 주는 추정값이다(청구서가 아니다)
export type Usage = { costUsd: number; inputTokens: number; outputTokens: number }
export type UsageRow = { id: string; today: Usage; month: Usage }
// 폴더별, 프로바이더별 합계. 이번 달에 많이 쓴 순서다
export type UsageReport = { folders: UsageRow[]; providers: UsageRow[] }

export const NO_USAGE: Usage = { costUsd: 0, inputTokens: 0, outputTokens: 0 }
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

// result 메시지의 누적값. 비용이 없으면(ACP 에이전트) null. 캐시를 읽고 쓴 토큰도 입력으로 센다
export function usageOfResult(msg: { total_cost_usd?: unknown; modelUsage?: unknown }): Usage | null {
  if (typeof msg.total_cost_usd !== 'number') return null
  const models = typeof msg.modelUsage === 'object' && msg.modelUsage !== null ? (Object.values(msg.modelUsage) as Array<Record<string, unknown> | null>) : []
  let inputTokens = 0
  let outputTokens = 0
  for (const m of models) {
    inputTokens += num(m?.inputTokens) + num(m?.cacheReadInputTokens) + num(m?.cacheCreationInputTokens)
    outputTokens += num(m?.outputTokens)
  }
  return { costUsd: msg.total_cost_usd, inputTokens, outputTokens }
}

export function addUsage(a: Usage, b: Usage): Usage {
  return { costUsd: a.costUsd + b.costUsd, inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens }
}

// 누적값이 줄었으면 세션이 /clear로 다시 센 것이라 새 값을 그대로 쓴다
export function usageDelta(prev: Usage, next: Usage): Usage {
  if (next.costUsd < prev.costUsd) return next
  return { costUsd: next.costUsd - prev.costUsd, inputTokens: Math.max(0, next.inputTokens - prev.inputTokens), outputTokens: Math.max(0, next.outputTokens - prev.outputTokens) }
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

export function formatCost(usd: number): string {
  return usd > 0 && usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)
}
