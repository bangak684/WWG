import { expect, test, vi } from 'vitest'
import { ImageUploads } from './image-uploads'

const png = Buffer.from('89504e470d0a1a0a00000000', 'hex')

test('전송 준비가 중단되면 만료 후 임시 이미지를 폐기한다', () => {
  vi.useFakeTimers()
  try {
    const store = new ImageUploads(100)
    const first = store.stage(png)
    vi.advanceTimersByTime(50)
    const second = store.stage(png)
    vi.advanceTimersByTime(51)
    expect(() => store.take([second, first])).toThrow('다시')
    expect(store.take([second])).toEqual([{ mediaType: 'image/png', data: png }])
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

test('다른 바이트를 포함한 큰 버퍼의 일부만 전달해도 해당 범위만 사용한다', () => {
  const store = new ImageUploads()
  const combined = Buffer.concat([Buffer.from('앞'), png, Buffer.from('뒤')])
  const token = store.stage(combined.subarray(3, 3 + png.length))
  expect(store.take([token])[0].data.equals(png)).toBe(true)
  expect(() => store.take([token])).toThrow()
})
