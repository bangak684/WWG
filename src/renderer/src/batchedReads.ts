// 같은 대상을 여러 번 갱신해도 한 번에 하나만 읽는다. 진행 중 알림은 다음 조회 한 번으로 반영한다.
// 첫 알림의 시각을 기준으로 묶어 알림이 계속 들어와도 읽기가 밀리지 않는다.
export function batchedReads<K, V>(
  delay: number,
  read: (key: K) => Promise<V>,
  apply: (value: V, key: K) => void,
  fail: (error: unknown, retry: () => void) => void,
) {
  type Batch = { timer?: ReturnType<typeof setTimeout>; queued: boolean }
  const pending = new Map<K, Batch>()

  function request(key: K) {
    const current = pending.get(key)
    if (current) {
      if (current.timer === undefined) current.queued = true
      return
    }
    const batch: Batch = { queued: false }
    pending.set(key, batch)
    batch.timer = setTimeout(async () => {
      batch.timer = undefined
      try {
        const value = await read(key)
        if (pending.get(key) === batch) apply(value, key)
      } catch (error) {
        if (pending.get(key) === batch && !batch.queued) fail(error, () => request(key))
      } finally {
        if (pending.get(key) === batch) {
          pending.delete(key)
          if (batch.queued) request(key)
        }
      }
    }, delay)
  }

  function clear() {
    for (const batch of pending.values()) clearTimeout(batch.timer)
    pending.clear()
  }
  return { request, clear }
}
