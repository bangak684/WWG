// SDK의 query()에 넘기는 입력 줄. 읽는 쪽은 하나뿐이다.
export function createQueue<T>(): { push(value: T): void; end(): void; iterable: AsyncIterable<T> } {
  const values: T[] = []
  let ended = false
  let wake: (() => void) | null = null
  return {
    push(value) {
      if (ended) return
      values.push(value)
      wake?.()
    },
    end() {
      ended = true
      wake?.()
    },
    iterable: {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          if (values.length) yield values.shift() as T
          else if (ended) return
          else await new Promise<void>((resolve) => (wake = resolve))
        }
      },
    },
  }
}
