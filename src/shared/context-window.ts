import type { SessionView } from './types'

export type ContextSample = { totalTokens?: number; maxTokens?: number; rawMaxTokens?: number; percentage?: number }
export type WindowReading = Pick<SessionView, 'contextPercent' | 'contextTokens' | 'contextReport'>
export const EMPTY_CONTEXT: WindowReading = { contextPercent: null, contextTokens: null, contextReport: null }

export function contextReading({ totalTokens, rawMaxTokens, maxTokens, percentage }: ContextSample): WindowReading {
  const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
  const limit = [rawMaxTokens, maxTokens].find((n) => count(n) && n > 0) ?? null
  const validPercent = typeof percentage === 'number' && Number.isFinite(percentage) && percentage >= 0
  if (!count(totalTokens) && !validPercent) return EMPTY_CONTEXT
  return {
    contextTokens: count(totalTokens) ? { used: totalTokens, limit } : null,
    contextPercent: count(totalTokens) && limit ? totalTokens / limit * 100 : validPercent ? percentage : null,
  }
}

const number = new Intl.NumberFormat('ko-KR')
const pct = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2 })
const time = new Intl.DateTimeFormat('ko-KR', { hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' })
export function contextLabels({ contextPercent: p, contextTokens: tokens, contextReport, turnId }: WindowReading & { turnId?: string }) {
  const previous = !!(turnId && contextReport && contextReport.turn !== turnId)
  const reported = contextReport ? (previous ? '이전 요청 보고' : '마지막 보고') + ' ' + time.format(contextReport.at) : ''
  const percent = p === null ? '' : p > 0 && p < 0.005 ? '<0.01%' : p < 100 && p >= 99.995 ? '>99.99%' : pct.format(p) + '%'
  const counts = tokens ? number.format(tokens.used) + (tokens.limit ? ' / ' + number.format(tokens.limit) : '') + ' 토큰' : ''
  const left = tokens?.limit ? tokens.limit - tokens.used : null
  const remaining = left === null ? '' : number.format(Math.abs(left)) + (left < 0 ? ' 토큰 초과' : ' 토큰 남음')
  const title = [counts, percent, remaining, reported].filter(Boolean).join(' · ') || 'CLI에서 컨텍스트 사용량을 보내지 않았습니다.'
  return { percent, counts, remaining, title, previous, reported }
}
