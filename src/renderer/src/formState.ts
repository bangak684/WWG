// 같은 양식을 여러 위치에서 열어도 입력과 전송 잠금이 한 곳에서 갱신된다.
export function formState<T extends object>(initial: T) {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    read: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    update(change: Partial<T>) {
      value = { ...value, ...change }
      for (const listener of listeners) listener()
    },
  }
}
