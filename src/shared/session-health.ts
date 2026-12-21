import type { Diagnostic } from './diagnostics'

// 한 번의 연결과 현재 요청만 관찰한다. 원문, 경로, 도구 인자나 인증 정보는 보관하지 않는다.
export type SessionHealth = {
  connection: 'connecting' | 'connected' | 'standby' | 'recovering' | 'lost' | 'stopping'
  connectedAt?: number
  canResume?: boolean
  lastSignalAt: number
  firstOutputAt?: number
  finishedAt?: number
  peakRate?: number
  cause?: Diagnostic['cause']
  phase?: 'answer' | 'tool' | 'reasoning' | 'waiting'
}

export const QUIET_AFTER_MS = 60_000
export const STOP_TIMEOUT_MS = 8000

// 조각마다 상태 전체를 전송하지 않는다. 단계, 첫 출력, 완료는 즉시 갱신한다.
export function activity(health: SessionHealth, now: number, phase?: SessionHealth['phase'], rate?: number) {
  const first = phase === 'answer' && health.firstOutputAt == null
  const peak = rate != null && Number.isFinite(rate) && rate > (health.peakRate ?? 0)
  if (!first && !peak && (!phase || phase === health.phase) && now - health.lastSignalAt < 1000) return
  return { ...health, lastSignalAt: now, ...(phase && { phase }), ...(first && { firstOutputAt: now }), ...(peak && { peakRate: rate }) }
}

export type ProcessLoad = { processes: number; cpu: number; rssMiB: number }
export type ProcessSample = { at: number; app: ProcessLoad; cli?: ProcessLoad }

type Measured = Pick<import('./types').SessionView, 'state' | 'turnLive' | 'turnUsage' | 'turnUsageInterim' | 'turnStartedAt' | 'health'>

export function averageSpeed(view: Measured) {
  const live = view.turnLive
  if (live?.average != null && Number.isFinite(live.average) && live.average > 0) {
    const scope = live.averageScope === 'request' ? 'request' : live.source ? 'answer' : 'generation'
    return { rate: live.average, scope } as const
  }
  const finish = view.health?.finishedAt
  const start = view.turnStartedAt
  const tokens = (!view.turnUsageInterim && view.turnUsage?.outputTokens != null) ? view.turnUsage.outputTokens : live?.outputTokens
  if (view.state !== 'idle' || view.health?.cause || start == null || finish == null || finish - start < 100 ||
      !tokens || tokens <= 0 || !Number.isSafeInteger(tokens)) return null
  return { rate: 1000 * tokens / (finish - start), scope: 'request' } as const
}
