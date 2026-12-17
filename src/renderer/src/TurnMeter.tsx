import { useEffect, useMemo, useRef, useState } from 'react'
import { tokenNumber, tokenSummary, type TurnTokens } from '../../shared/turn-tokens'
import type { Entry, SessionView } from '../../shared/types'

export function visibleTurn(entries: Entry[], id: string) {
  // 협업 결과 정리는 별도의 사용자 글 없이 시작된다. 숨겨진 역할 지시는 화면 추정에 넣지 않는다.
  const index = entries.findLastIndex(e => e.id === id && (e.kind === 'user' || e.kind === 'note'))
  if (index === -1) return null
  const user = entries[index]
  const answers: string[] = []
  for (let i = index + 1; i < entries.length; ++i) {
    const e = entries[i]
    if (e.kind === 'user') break
    if (e.kind === 'assistant' && e.text) answers.push(e.text)
  }
  return { prompt: user.kind === 'user' ? user.text : '', output: answers.join('\n\n') }
}

type Sample = { at: number; tokens: number }
export function recentRate(samples: Sample[], at: number) {
  const end = samples.at(-1)
  const start = samples.find(s => at - s.at <= 3000)
  if (!start || !end || at - end.at > 1400 || end.at - start.at < 450 || end.tokens <= start.tokens) return null
  return Math.round((end.tokens - start.tokens) * 10000 / (end.at - start.at)) / 10
}

// 조각이 도착한 시각으로 잰다. 대기나 도구 실행 뒤 첫 조각을 긴 구간의 속도로 환산하지 않는다.
export function outputSpeed() {
  let samples: Sample[] = []
  let trend: number[] = []
  let duration = 0
  let delta = 0
  return (tokens: number, at: number) => {
    const prev = samples.at(-1)
    if (prev && (at <= prev.at || tokens === prev.tokens)) return null
    if (!prev || at - prev.at > 1400 || tokens < prev.tokens) {
      samples = []
      trend = []
    } else {
      delta += tokens - prev.tokens
      duration += at - prev.at
    }
    samples = samples.filter(s => at - s.at <= 3000)
    samples.push({ at, tokens })
    const rate = recentRate(samples, at)
    if (rate !== null) trend = [...trend.slice(-15), rate]
    return { rate, trend, average: duration < 450 ? null : Math.round(delta * 10000 / duration) / 10 }
  }
}

type Reading = NonNullable<ReturnType<ReturnType<typeof outputSpeed>>>
type TextSample = { prompt: string; output: string; at: number }
type MeterView = Pick<SessionView, 'state' | 'turnUsage' | 'turnUsageInterim'>
export const measuring = (view: MeterView) => view.state === 'running' || view.state === 'requires_action' ||
  !!view.turnUsageInterim || view.turnUsage?.outputTokens == null

function useVisibleCount(view: SessionView, id: string) {
  // 입력만 먼저 도착하거나 중간 usage_update가 와도 글자 스트림은 계속 센다.
  const needsCount = measuring(view)
  const body = useMemo(() => needsCount ? visibleTurn(view.entries, id) : null, [needsCount, view.entries, id])
  const [count, setCount] = useState<TurnTokens>()
  const [speed, setSpeed] = useState<Reading>()
  const [failed, setFailed] = useState(false)
  const sink = useRef<((next: TextSample) => void) | null>(null)
  const available = !!body
  useEffect(() => {
    if (!available) return
    let worker: Worker | undefined
    let next: TextSample | undefined
    let sentAt: number | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let stale: ReturnType<typeof setTimeout> | undefined
    let release: ReturnType<typeof setTimeout> | undefined
    const observe = outputSpeed()
    const close = () => { worker?.terminate(); worker = undefined }
    const dispatch = () => {
      timer = undefined
      if (!next || sentAt !== undefined) return
      clearTimeout(release)
      if (!worker) {
        try {
          const w = new Worker(new URL('./token-worker.ts', import.meta.url), { type: 'module' })
          worker = w
          w.onerror = () => { if (worker === w) { setFailed(true); close(); sentAt = undefined } }
          w.onmessage = (event: MessageEvent<TurnTokens | null>) => {
            if (worker !== w || sentAt === undefined) return
            const at = sentAt
            sentAt = undefined
            const value = event.data
            setFailed(!value)
            if (value) {
              setCount(value)
              const step = value.outputTokens ? observe(value.outputTokens, at) : null
              if (step) {
                setSpeed(step)
                clearTimeout(stale)
                stale = setTimeout(() => setSpeed(old => old && { ...old, rate: null, trend: [] }), 1400)
              }
            }
            if (next && timer === undefined) dispatch()
            else release = setTimeout(close, 12000)
          }
        } catch { setFailed(true); return }
      }
      sentAt = next.at
      worker.postMessage({ prompt: next.prompt, output: next.output })
      next = undefined
    }
    sink.current = sample => {
      // 한 번에 한 작업만 보낸다. 빠른 스트림에서 워커가 밀려도 최신 본문 하나만 기다린다.
      next = sample
      if (timer === undefined && sentAt === undefined) timer = setTimeout(dispatch, 100)
    }
    return () => {
      clearTimeout(stale)
      clearTimeout(timer)
      clearTimeout(release)
      sink.current = null
      close()
    }
  }, [available, id])
  useEffect(() => {
    if (!body) return
    const chunk = view.streamingText ?? ''
    const output = body.output && chunk ? body.output + '\n\n' + chunk : body.output || chunk
    sink.current?.({ prompt: body.prompt, output, at: performance.now() })
  }, [body, view.streamingText])
  return { count, speed, failed }
}

const estimate = '이 Mac에서 화면의 질문·답변 텍스트를 o200k_base로 셉니다. 대화 이력, 도구, 이미지, 추론과 모델별 차이로 실제 사용량과 다를 수 있습니다.'
const rateLabel = (n: number) => n.toLocaleString('ko-KR', { maximumFractionDigits: 1 }) + ' 토큰/초'
function Trend({ samples }: { samples: number[] }) {
  if (samples.length < 2) return null
  const high = Math.max(1, ...samples)
  return <svg className="output-trend" viewBox="0 0 64 16" aria-hidden="true">
    {samples.map((n,i) => {
      const height = Math.max(2, Math.round(n / high * 15))
      return <rect key={i} rx="1.25" x={(16 - samples.length + i)*4} width="2.8" y={16-height} height={height} />
    })}
  </svg>
}

// 화면에서 관측한 토큰과 CLI가 알려 준 사용량은 별개의 수치다. 두 개를 더하거나 세션 누적에 추정치를 쓰지 않는다.
export function TurnMeter({ view, id, compact = false }: { view: SessionView; id: string; compact?: boolean }) {
  const { count, speed, failed } = useVisibleCount(view, id)
  const reported = view.turnUsage
  const running = view.state === 'running'
  const waiting = view.state === 'requires_action'
  const live = running || waiting
  const showOutput = (live || !!view.turnUsageInterim || reported?.outputTokens === null) && !failed
  const rate = speed?.rate
  const average = speed?.average
  const t = reported || count
  const label = live ? (waiting ? '승인 대기' : '실시간') : '이번 요청'
  const explanation = reported ? 'CLI가 보고한 요청 사용량입니다. 캐시와 추론은 합계에 한 번만 포함됩니다.' : estimate
  return <div className={'turn-meter' + (running ? ' turn-meter-running' : '') + (compact ? ' turn-compact' : '')}>
    {showOutput && <div className="live-output" aria-label="화면에 출력된 토큰" title={estimate + ' 속도는 최근 3초간 도착한 답변을 기준으로 합니다.'}>
      <span className="turn-meter-label">{label}</span>
      <strong className="output-count">출력 약 {tokenNumber(count?.outputTokens ?? 0)} 토큰</strong>
      {running && <span className="turn-rate">{rate != null ? rateLabel(rate) : count?.outputTokens ? '속도 측정 대기' : '첫 출력 대기'}</span>}
      {running && rate != null && <Trend samples={speed!.trend} />}
      <span className="turn-source">화면 추정</span>
    </div>}
    {(!compact || !showOutput || !!reported) && <div className="turn-summary" title={[explanation, t && tokenSummary(t)].filter(Boolean).join(' ')}>
      {!showOutput && <span className="turn-meter-label">{label}</span>}
      {!t || (!reported && failed) ? <span>{failed ? '사용량 미제공' : '토큰 계산 중…'}</span> : <>
        {t.inputTokens != null && <span className="turn-split">입력 {tokenNumber(t.inputTokens)}</span>}
        {(!showOutput || reported) && t.outputTokens != null && <strong className="turn-split turn-output">출력 {tokenNumber(t.outputTokens)}</strong>}
        {t.totalTokens != null && <span className="turn-total">합계 {reported ? '' : '약 '}{tokenNumber(t.totalTokens)} 토큰</span>}
        {!live && average != null && <span className="turn-average" title="화면에 답변이 이어진 구간의 평균 속도 추정값입니다.">평균 약 {rateLabel(average)}</span>}
        <span className="turn-source">{reported ? view.turnUsageInterim ? 'CLI 중간 보고' : 'CLI 보고' : '텍스트 추정'}</span>
      </>}
    </div>}
  </div>
}
