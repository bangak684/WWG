import { expect, test } from 'vitest'
import { createQueue } from './queue'

test('넣은 순서대로 나오고 end에서 끝난다', async () => {
  const q = createQueue<number>()
  q.push(1)
  const seen: number[] = []
  const done = (async () => { for await (const v of q.iterable) seen.push(v) })()
  q.push(2)
  await Promise.resolve()
  q.push(3)
  q.end()
  q.push(4)
  await done
  expect(seen).toEqual([1, 2, 3])
})
