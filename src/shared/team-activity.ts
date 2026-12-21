import { ended, type Job } from './desk'
import { tokenNumber } from './turn-tokens'
import { averageSpeed } from './session-health'
import type { SessionView } from './types'

export type TeamMeter = {
  output?: number
  estimated?: boolean
  interim?: boolean
  rate?: number
  average?: boolean
  request?: boolean
}

// 화면에 표시된 다른 차례의 사용량이나 같은 세션의 누적치를 이번 배정에 더하지 않는다.
export function teamMeter(view: SessionView): TeamMeter | undefined {
  const live = view.turnLive
  const reported = view.turnUsage?.outputTokens
  const measured = reported != null && (!view.turnUsageInterim || !live?.outputTokens)
  const output = measured ? reported : live?.outputTokens
  const finished = view.state === 'idle' || live?.phase === 'done'
  const avg = finished ? averageSpeed(view) : null
  const rate = finished ? avg?.rate : live?.rate
  if (output == null && rate == null) return
  return {
    ...(output != null && { output }),
    ...(!measured && live?.estimated && { estimated: true }),
    ...(measured && view.turnUsageInterim && { interim: true }),
    ...(rate != null && rate > 0 && Number.isFinite(rate) && { rate }),
    ...(avg && { average: true, request: avg.scope === 'request' }),
  }
}

export function meterFor(job: Job, view?: SessionView) {
  if (ended(job.status)) return job.step?.meter
  if (!view || (job.step?.turnId ? view.turnId !== job.step.turnId : (view.turnStartedAt ?? 0) < job.created)) return
  return teamMeter(view)
}

export function teamOutput(jobs: Job[], views: Record<string,SessionView> = {}) {
  let total = 0
  let count = 0
  let measured = 0
  let approximate = false
  for (const job of jobs) {
    if (!job.step || !job.role || job.status === 'starting' || job.status === 'queued') continue
    count++
    const meter = meterFor(job, job.key ? views[job.key] : undefined)
    if (meter?.output == null || (meter.estimated && !meter.output)) continue
    total += meter.output
    measured++
    if (meter.estimated || meter.interim) approximate = true
  }
  return measured ? '담당자 출력 ' + (approximate ? '약 ' : '') + tokenNumber(total) + ' 토큰' +
    (measured < count ? ' · ' + measured + '/' + count + '건 집계' : '') : ''
}

// 최신 담당자 화면은 즉시 다시 열 수 있게 둔다. 팀의 지시, 답변과 통계는 작업 기록에 남는다.
export function workerCacheOverflow(views: Record<string, SessionView>, keep: (view: SessionView) => boolean) {
  const ready = Object.values(views).filter(v => v.workerEndedAt !== undefined && v.subagent && v.sessionId &&
    !v.teamId && !v.pending.length && !v.outbox && !v.changingMode && (v.state === 'idle' || v.state === 'error') && !keep(v))
  if (ready.length <= 16) return []
  ready.sort((a,b) => b.workerEndedAt! - a.workerEndedAt!)
  return ready.slice(16,80).map(v => v.key)
}
