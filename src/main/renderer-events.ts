import type { WwgEvent } from '../shared/types'

type Patch = Extract<WwgEvent, { type: 'patch' }>['patch']
const measurements = new Set<keyof Patch>(['turnLive', 'turnUsage', 'turnUsageInterim', 'health', 'contextPercent', 'contextTokens', 'usage'])

// 한 프레임 안의 글 조각과 계측값을 모은다. 상태와 알림은 메인에서 즉시 처리한다.
export function rendererEvents(deliver: (event: WwgEvent) => void) {
  const pending = new Map<string, string>()
  const readings = new Map<string, Patch>()
  let timer: ReturnType<typeof setTimeout> | undefined

  function drain() {
    for (const [key, text] of pending) deliver({ type: 'delta', key, text })
    pending.clear()
    for (const [key, patch] of readings) deliver({ type: 'patch', key, patch })
    readings.clear()
  }

  function tick() {
    timer = undefined
    if (!pending.size && !readings.size) return
    drain()
    timer = setTimeout(tick, 16)
  }

  // 답변 확정, 승인, 세션 삭제와 전체 스냅샷보다 앞에 남은 글을 먼저 보낸다.
  function flush() {
    clearTimeout(timer)
    timer = undefined
    drain()
  }

  function send(event: WwgEvent) {
    // 속도·토큰 통계가 다른 대화의 글 묶음을 계속 끊지 않게 한다. turnId,
    // 상태 변경, 승인, 오류 본문, 확정 응답과 초기화는 이 경로를 지나지 않는다.
    if (timer !== undefined && event.type === 'patch' && Object.keys(event.patch).every(k => measurements.has(k as keyof Patch))) {
      readings.set(event.key, { ...readings.get(event.key), ...event.patch })
      return
    }
    if (event.type !== 'delta') {
      if (timer !== undefined) flush()
      deliver(event)
    } else if (timer === undefined) {
      deliver(event)
      timer = setTimeout(tick, 16)
    } else {
      pending.set(event.key, (pending.get(event.key) ?? '') + event.text)
    }
  }
  return { send, flush }
}
