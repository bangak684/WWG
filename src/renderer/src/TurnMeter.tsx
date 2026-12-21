import { averageSpeed } from '../../shared/session-health'
import { outputSpeed } from '../../shared/output-speed'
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

type Reading = NonNullable<ReturnType<ReturnType<typeof outputSpeed>>>
type TextSample = { prompt: string; output: string; at: number }
type MeterView = Pick<SessionView, 'state' | 'turnUsage' | 'turnUsageInterim' | 'turnLive' | 'turnStartedAt' | 'health'>
export const measuring = (view: MeterView) => !view.turnLive && (view.state === 'running' || view.state === 'requires_action' ||
  !!view.turnUsageInterim || view.turnUsage?.outputTokens == null)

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
export const rateLabel = (n: number) => (n > 0 && n < 0.05 ? '0.1 미만' : n.toLocaleString('ko-KR', { maximumFractionDigits: 1 })) + ' 토큰/초'

export function completedSpeed(view: MeterView) {
  if (view.turnLive?.phase !== 'done' && (view.state === 'running' || view.state === 'requires_action')) return null
  const average = averageSpeed(view)
  if (!average) return null
  const request = average.scope === 'request'
  return {
    label: (request ? '요청 평균 약 ' : '평균 약 ') + rateLabel(average.rate),
    title: request ? '출력 토큰을 요청부터 완료까지 걸린 시간으로 나눴습니다. 첫 응답 대기와 도구 실행 시간도 포함합니다.'
      : average.scope === 'answer' ? '답변 조각을 연속으로 받은 구간의 평균입니다. 첫 응답 대기와 도구 실행 시간은 제외합니다.'
      : '하네스에서 출력을 생성한 구간의 평균 속도입니다.',
  }
}

export function outputProgress(phase: NonNullable<SessionView['health']>['phase'], hasText: boolean) {
  if (phase === 'reasoning') return '추론 중'
  if (phase === 'tool') return '도구 실행 중'
  if (phase === 'waiting' && hasText) return '다음 단계 대기'
  return hasText ? '답변 수신 중' : '첫 출력 대기'
}

// 하네스가 보내는 출력에는 이번 요청에서 완료된 단계의 출력도 포함된다.
export function liveReading(view: MeterView) {
  const stream = view.turnLive
  if (!stream) return null
  const active = view.state === 'running' || view.state === 'requires_action'
  const finished = !active || stream.phase === 'done'
  if (finished && !view.turnUsageInterim && view.turnUsage?.outputTokens != null) return null
  const text = stream.source === 'codex' ? 'Codex' : stream.source === 'cli' ? 'CLI' : null
  const phases = {
    reasoning: '추론 중', answer: '답변 작성 중', tool: text ? '도구 실행 중' : '도구 호출 준비 중',
    waiting: stream.outputTokens ? '다음 단계 대기' : '응답 준비 중', done: '이번 요청',
  }
  const generating = !finished && view.state === 'running' && stream.phase !== 'waiting'
  return {
    phase: view.state === 'requires_action' ? '승인 대기' : finished ? '이번 요청' : phases[stream.phase],
    output: '출력 ' + (stream.estimated ? '약 ' : '') + tokenNumber(stream.outputTokens) + ' 토큰',
    rate: generating && stream.rate != null ? rateLabel(stream.rate)
      : text && view.state === 'running' && !finished && stream.average != null ? '평균 약 ' + rateLabel(stream.average) : null,
    source: text ? text + ' 답변 추정' : stream.estimated ? '하네스 추정' : '하네스 보고',
    title: text ? text + '에서 받은 답변 텍스트만 o200k_base로 셉니다. 최근 3초 동안의 수신 속도이며, 출력이 멈추면 답변 구간의 평균을 표시합니다.'
      : '추론과 도구 호출을 포함한 이번 요청의 출력입니다. 완료된 단계의 출력도 포함됩니다.' +
      (stream.estimated ? ' 생성 중 추정치는 최종 사용량과 다를 수 있습니다.' : ''),
  }
}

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
  const stream = liveReading(view)
  const showOutput = !view.turnLive && (live || !!view.turnUsageInterim || reported?.outputTokens === null) && !failed
  const showSummary = !!reported || (!stream && (!compact || !showOutput))
  const rate = view.health?.phase === 'tool' || view.health?.phase === 'reasoning' ? null : speed?.rate
  const average = completedSpeed(view) ?? (!live && !view.turnLive && speed?.average != null
    ? { label: '평균 약 ' + rateLabel(speed.average), title: '화면에 답변이 이어진 구간의 평균 속도 추정값입니다.' } : null)
  const finalAverage = average && <span className="turn-average" title={average.title}>{average.label}</span>
  const t = reported || (!view.turnLive ? count : undefined)
  const label = live && view.turnLive?.phase !== 'done' ? (waiting ? '승인 대기' : '실시간') : '이번 요청'
  const subtotal = !!view.turnLive && !view.turnLive.source && view.turnUsageInterim
  const explanation = subtotal ? '이번 요청에서 완료된 단계만 집계한 사용량입니다.'
    : reported ? 'CLI가 보고한 요청 사용량입니다. 캐시와 추론은 합계에 한 번만 포함됩니다.' : estimate
  return <div className={'turn-meter' + (running ? ' turn-meter-running' : '') + (compact ? ' turn-compact' : '')}>
    {stream && <div className="live-output" role="group" aria-label={view.turnLive?.source === 'codex' ? 'Codex 답변 토큰' : view.turnLive?.source === 'cli' ? 'CLI 답변 토큰' : '하네스 출력 토큰'} title={stream.title}>
      <span className="turn-meter-label">{stream.phase}</span>
      <strong className="output-count">{stream.output}</strong>
      {stream.rate && <span className="turn-rate">{stream.rate}</span>}
      {running && view.turnLive?.trend && <Trend samples={view.turnLive.trend} />}
      {!reported && finalAverage}
      <span className="turn-source">{stream.source}</span>
    </div>}
    {showOutput && <div className="live-output" aria-label="화면에 출력된 토큰" title={estimate + ' 속도는 최근 3초간 도착한 답변을 기준으로 합니다.'}>
      <span className="turn-meter-label">{label}</span>
      <strong className="output-count">출력 약 {tokenNumber(count?.outputTokens ?? 0)} 토큰</strong>
      {running && <span className="turn-rate">{rate != null ? rateLabel(rate) : speed?.average != null ? '평균 약 ' + rateLabel(speed.average) : outputProgress(view.health?.phase, !!count?.outputTokens)}</span>}
      {running && rate != null && <Trend samples={speed!.trend} />}
      <span className="turn-source">화면 추정</span>
    </div>}
    {showSummary && <div className="turn-summary" title={[explanation, t && tokenSummary(t)].filter(Boolean).join(' ')}>
      {!showOutput && !stream && <span className="turn-meter-label">{label}</span>}
      {subtotal && <span>완료된 단계</span>}
      {!t || (!reported && failed) ? <span>{failed ? '사용량 미제공' : '토큰 계산 중…'}</span> : <>
        {t.inputTokens != null && <span className="turn-split">입력 {tokenNumber(t.inputTokens)}</span>}
        {(!showOutput || reported) && t.outputTokens != null && <strong className="turn-split turn-output">출력 {tokenNumber(t.outputTokens)}</strong>}
        {t.totalTokens != null && <span className="turn-total">합계 {reported ? '' : '약 '}{tokenNumber(t.totalTokens)} 토큰</span>}
        {finalAverage}
        <span className="turn-source">{reported ? view.turnUsageInterim ? 'CLI 중간 보고' : 'CLI 보고' : '텍스트 추정'}</span>
      </>}
    </div>}
  </div>
}
