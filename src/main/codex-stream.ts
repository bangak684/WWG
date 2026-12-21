import { createIncrementalCounter } from 'gpt-tokenizer/encoding/o200k_base'
import { outputSpeed } from '../shared/output-speed'
import type { MeterListener, TurnLive, TurnTokens } from '../shared/turn-tokens'

// 화면을 전환하거나 여러 조각이 한 번에 렌더링되어도 원래 CLI 수신 시각을 쓴다.
// 본문만 센다. 추론은 단계만 표시하며 도구 인자와 컨텍스트 점유량은 출력이 아니다.
export function codexStream(id: string, emit: MeterListener) {
  return textStream(id, emit, 'codex')
}

export function textStream(id: string, emit: MeterListener, source: 'codex' | 'cli', now = Date.now, start = now()) {
  const observe = outputSpeed(180)
  const counter = createIncrementalCounter({ disallowedSpecial: new Set<string>() })
  let phase: TurnLive['phase'] = 'waiting'
  let last = start
  let pending = ''
  let received = start
  let output = 0
  let average: number | undefined
  let peakRate = 0
  let stale: ReturnType<typeof setTimeout> | undefined
  let finished = false
  const publish = (sample?: ReturnType<typeof observe>, usage?: TurnTokens | null) => {
    const elapsed = now() - start
    const outputTokens = usage?.outputTokens ?? output
    const request = average == null && elapsed >= 100 && outputTokens > 0 && phase === 'done'
    const turnLive: TurnLive = {
      source, phase, outputTokens, estimated: usage?.outputTokens == null,
      ...(sample?.rate != null && { rate: sample.rate, trend: sample.trend }),
      ...(average != null && { average }),
      ...(phase === 'done' && peakRate > 0 && { peakRate }),
      ...(request && { averageScope: 'request', average: Math.round(outputTokens * 10000 / elapsed) / 10 }),
    }
    emit(id, { turnLive, ...(usage && { turnUsage: usage, turnUsageInterim: false }) })
  }
  // 빠른 스트림에서는 여러 조각을 묶고 마지막 수신 시각을 쓴다. 대기와 완료 직전에도 비운다.
  const flush = () => {
    if (!pending) return
    output = counter.append(pending)
    pending = ''
    const sample = observe(output, received)
    if (sample?.average != null) average = sample.average
    if (sample?.rate != null) peakRate = Math.max(peakRate, sample.rate)
    return sample
  }
  const pause = (next: 'waiting' | 'tool' | 'reasoning') => {
    if (finished || phase === next) return
    clearTimeout(stale)
    flush()
    observe.pause()
    phase = next
    publish()
  }
  publish()
  return {
    pause,
    answer(piece: string) {
      if (finished || !piece) return
      received = now()
      pending += piece
      if (phase === 'answer' && received - last < 90) return
      phase = 'answer'
      last = received
      publish(flush())
      clearTimeout(stale)
      stale = setTimeout(() => pause('waiting'), 1400)
    },
    dispose() {
      if (finished) return
      finished = true
      clearTimeout(stale)
      pending = ''
      counter.reset()
    },
    finish(usage?: TurnTokens | null) {
      if (finished) return
      finished = true
      clearTimeout(stale)
      flush()
      counter.reset()
      phase = 'done'
      publish(undefined, usage)
    },
  }
}
