import { useEffect, useMemo, useRef, useState } from 'react'
import { tokenNumber, tokenSummary, type TurnTokens } from '../../shared/turn-tokens'
import type { Entry, SessionView } from '../../shared/types'

export function visibleTurn(entries: Entry[], id: string) {
  const index = entries.findLastIndex(e => e.id === id && e.kind === 'user')
  const user = entries[index]
  if (user?.kind !== 'user') return null
  // 완료된 메시지만 합치고, 아직 확정되지 않은 마지막 조각은 호출부에서 한 번만 붙인다.
  const answers = entries.slice(index + 1).flatMap(e => e.kind === 'assistant' && e.text ? [e.text] : [])
  return { prompt: user.text, output: answers.join('\n\n') }
}

type Sample = { at: number; tokens: number }
export function recentRate(samples: Sample[], at: number) {
  const end = samples.at(-1)
  const start = samples.find(s => at - s.at <= 3000)
  if (!start || !end || at - end.at > 1400 || end.at - start.at < 450 || end.tokens <= start.tokens) return null
  return Math.round((end.tokens - start.tokens) * 10000 / (end.at - start.at)) / 10
}

function useVisibleCount(view: SessionView, id: string) {
  const needsCount = !view.turnUsage
  const body = useMemo(() => needsCount ? visibleTurn(view.entries, id) : null, [needsCount, view.entries, id])
  const [count, setCount] = useState<TurnTokens>()
  const [rate, setRate] = useState<number | null>(null)
  const [failed, setFailed] = useState(false)
  const worker = useRef<Worker | null>(null)
  const pending = useRef<{ prompt: string; output: string } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => {
    if (!needsCount) return
    let w: Worker
    try { w = new Worker(new URL('./token-worker.ts', import.meta.url), { type: 'module' }) }
    catch { setFailed(true); return }
    worker.current = w
    let samples: Sample[] = []
    let stale: ReturnType<typeof setTimeout> | undefined
    w.onmessage = (event: MessageEvent<TurnTokens | null>) => {
      if (worker.current !== w) return
      const value = event.data
      setFailed(!value)
      if (!value) return
      setCount(value)
      if (value.outputTokens) {
        const at = performance.now()
        samples = samples.filter(s => at - s.at <= 3000)
        samples.push({ at, tokens: value.outputTokens })
        setRate(recentRate(samples, at))
        clearTimeout(stale)
        stale = setTimeout(() => setRate(null), 1400)
      }
    }
    w.onerror = () => setFailed(true)
    return () => {
      clearTimeout(stale)
      clearTimeout(timer.current)
      timer.current = undefined
      worker.current = null
      pending.current = null
      w.terminate()
    }
  }, [needsCount])
  useEffect(() => {
    if (!body || !worker.current) return
    const chunk = view.streamingText
    const output = body.output && chunk ? body.output + '\n\n' + chunk : body.output || chunk
    pending.current = { prompt: body.prompt, output }
    // 폴링 없이 새 조각이 있을 때만, 한꺼번에 도착한 변경을 모아 보낸다.
    if (timer.current === undefined) timer.current = setTimeout(() => {
      timer.current = undefined
      if (pending.current) worker.current?.postMessage(pending.current)
      pending.current = null
    }, 120)
  }, [body, view.streamingText])
  return { count, rate, failed }
}

// 요청 ID가 바뀌면 독립된 계측기를 마운트한다. 이전 답변의 늦은 계산은 새 대화에 들어가지 않는다.
export function TurnMeter({ view, id }: { view: SessionView; id: string }) {
  const { count, rate, failed } = useVisibleCount(view, id)
  const reported = view.turnUsage
  const t = reported || count
  const running = view.state === 'running'
  const label = running ? '실시간' : view.state === 'requires_action' ? '승인 대기' : '이번 요청'
  const explanation = reported
    ? '에이전트가 이번 요청에 보고한 토큰입니다. 캐시와 추론은 합계에 한 번만 포함됩니다.'
    : '표시된 메시지와 답변만 이 Mac에서 o200k_base로 셉니다. 대화 기록, 도구, 추론, 이미지와 모델별 차이로 실제 사용량과 다를 수 있습니다.'
  const detail = t ? tokenSummary(t) : ''
  return <div className={'turn-meter' + (running ? ' turn-meter-running' : '')} title={[explanation, detail].filter(Boolean).join(' ')}>
    <span className="turn-meter-label">{label}</span>
    {!t || (!reported && failed) ? <span>{failed ? '사용량 미제공' : '토큰 계산 중…'}</span> : <>
      <span className="turn-total">{reported ? '' : '약 '}{tokenNumber(t.totalTokens)} 토큰</span>
      <span className="turn-split">입력 {tokenNumber(t.inputTokens)}</span>
      <span className="turn-split">출력 {tokenNumber(t.outputTokens)}</span>
      {running && !reported && rate !== null && <span className="turn-rate">{rate.toLocaleString('ko-KR')} 토큰/초</span>}
      <span className="turn-source">{reported ? 'CLI 보고' : '텍스트 추정'}</span>
    </>}
  </div>
}
