export type TurnLive = {
  outputTokens: number
  estimated: boolean
  phase: 'reasoning' | 'answer' | 'tool' | 'waiting' | 'done'
  source?: 'codex' | 'cli'
  trend?: number[]
  averageScope?: 'request'
  rate?: number
  peakRate?: number
  average?: number
}

export type MeterReading = {
  turnLive: TurnLive
  turnUsage?: TurnTokens
  turnUsageInterim?: boolean
  seq?: number
}
export type MeterListener = (id: string, reading: MeterReading) => void

export type TurnTokens = {
  inputTokens: number | null
  outputTokens: number | null
  totalTokens: number | null
  cachedTokens?: number
  thoughtTokens?: number
}

const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

// ACP prompt의 캐시 토큰은 입력과 별도이고, 추론 토큰은 출력에 이미 들어 있다.
// usage_update의 used는 컨텍스트 점유량이다. 요청별 토큰으로 바꾸지 않는다.
export function promptTokens(value: unknown): TurnTokens | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  const cachedTokens = [v.cachedReadTokens, v.cachedWriteTokens].filter(count).reduce((sum, n) => sum + n, 0)
  const inputTokens = count(v.inputTokens) ? v.inputTokens + cachedTokens : null
  const outputTokens = count(v.outputTokens) ? v.outputTokens : null
  const minimum = (inputTokens ?? cachedTokens) + (outputTokens ?? 0)
  if (!count(minimum)) return null
  const sum = inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : null
  const totalTokens = count(v.totalTokens) && v.totalTokens >= minimum ? v.totalTokens : sum
  if (inputTokens === null && outputTokens === null && totalTokens === null) return null
  return { inputTokens, outputTokens, totalTokens,
    ...(count(cachedTokens) && cachedTokens > 0 && { cachedTokens }),
    ...(count(v.thoughtTokens) && v.thoughtTokens > 0 && (outputTokens === null || v.thoughtTokens <= outputTokens) && { thoughtTokens: v.thoughtTokens }) }
}

const fmt = new Intl.NumberFormat('ko-KR')
export const tokenNumber = (n: number | null) => n === null ? '—' : fmt.format(n)
export function tokenSummary(t: TurnTokens) {
  return [
    t.inputTokens !== null && '입력 ' + tokenNumber(t.inputTokens),
    t.cachedTokens && '캐시 ' + tokenNumber(t.cachedTokens) + ' 포함',
    t.outputTokens !== null && '출력 ' + tokenNumber(t.outputTokens),
    t.thoughtTokens && '추론 ' + tokenNumber(t.thoughtTokens) + ' 포함',
    t.totalTokens !== null && '합계 ' + tokenNumber(t.totalTokens) + ' 토큰',
  ].filter(Boolean).join(' · ')
}
