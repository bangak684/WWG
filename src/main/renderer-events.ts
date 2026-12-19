import type { WwgEvent } from '../shared/types'

// 모델이 한꺼번에 보낸 글 조각만 묶는다. 세션 상태와 알림은 메인에서 즉시 처리한다.
export function rendererEvents(deliver: (event: WwgEvent) => void) {
  const pending = new Map<string, string>()
  let timer: ReturnType<typeof setTimeout> | undefined

  function drain() {
    for (const [key, text] of pending) deliver({ type: 'delta', key, text })
    pending.clear()
  }

  function tick() {
    timer = undefined
    if (!pending.size) return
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
