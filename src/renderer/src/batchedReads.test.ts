import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { batchedReads } from './batchedReads'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

test('한 팀의 갱신은 묶되 다른 폴더를 기다리게 하지 않고 마지막 상태도 반영한다', async () => {
  const read = vi.fn(async (dir: string) => dir)
  const apply = vi.fn()
  const { request } = batchedReads(80, read, apply, vi.fn())
  for (let i = 0; i < 20; i++) {
    request('/a')
    if (i === 4) request('/b')
    await vi.advanceTimersByTimeAsync(5)
  }
  expect(read.mock.calls).toEqual([['/a'],['/b']])
  await vi.advanceTimersByTimeAsync(60)
  expect(apply.mock.calls).toEqual([['/a','/a'],['/b','/b'],['/a','/a']])
})

test('느린 조회 중 변경이 여러 번 들어와도 요청이 겹치지 않고 딱 한 번 더 읽는다', async () => {
  let finish!: (value: string) => void
  const read = vi.fn((_dir: string) => new Promise<string>(resolve => { finish = resolve }))
  const apply = vi.fn()
  const { request } = batchedReads(16,read,apply,vi.fn())
  request('팀')
  await vi.advanceTimersByTimeAsync(16)
  for (let i=0; i<12; i++) request('팀')
  await vi.advanceTimersByTimeAsync(200)
  expect(read).toHaveBeenCalledTimes(1)
  finish('기존')
  await vi.advanceTimersByTimeAsync(16)
  expect(read).toHaveBeenCalledTimes(2)
  finish('최신')
  await vi.advanceTimersByTimeAsync(200)
  expect(apply.mock.calls).toEqual([['기존','팀'],['최신','팀']])
  expect(read).toHaveBeenCalledTimes(2)
})

test('화면 전환 후에는 이전 응답을 버리고 실패 알림에서 같은 대상을 재조회할 수 있다', async () => {
  let finish!: (value: string) => void
  const read = vi.fn((_dir: string) => Promise.resolve('최종'))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockRejectedValueOnce(new Error('실패'))
  const apply = vi.fn()
  const failed = vi.fn()
  const { request, clear } = batchedReads(16,read,apply,failed)
  request('팀')
  await vi.advanceTimersByTimeAsync(16)
  request('닫은 폴더')
  clear()
  request('팀')
  finish('닫은 화면')
  await vi.advanceTimersByTimeAsync(16)
  expect(apply).not.toHaveBeenCalled()
  expect(failed).toHaveBeenCalledTimes(1)
  failed.mock.calls[0][1]()
  await vi.advanceTimersByTimeAsync(16)
  expect(read.mock.calls).toEqual([['팀'],['팀'],['팀']])
  expect(apply.mock.calls).toEqual([['최종','팀']])
})
