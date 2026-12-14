import { expect, test } from 'vitest'
import { isBounds, usable } from './window-state'

const SCREEN = { x: 0, y: 0, width: 1512, height: 982 }

test('창 자리의 모양을 본다', () => {
  expect(isBounds({ x: 10, y: 20, width: 1280, height: 800 })).toBe(true)
  expect(isBounds({ x: -1400, y: 20, width: 1280, height: 800 })).toBe(true) // 왼쪽에 붙인 화면
  expect(isBounds({ x: 10, y: 20, width: 1280 })).toBe(false)
  expect(isBounds({ x: 10.5, y: 20, width: 1280, height: 800 })).toBe(false)
  expect(isBounds({ x: 10, y: 20, width: 100, height: 800 })).toBe(false) // 최소 크기보다 작다
  expect(isBounds(null)).toBe(false)
})

test('저장해 둔 자리는 제목 줄이 지금 연결된 화면 안에 있을 때만 쓴다', () => {
  const saved = { x: 100, y: 50, width: 1280, height: 800 }
  expect(usable(saved, [SCREEN])).toEqual(saved)
  // 떼어 낸 둘째 화면에 있던 창
  expect(usable({ ...saved, x: 2000 }, [SCREEN])).toBeNull()
  expect(usable({ ...saved, x: 2000 }, [SCREEN, { x: 1512, y: 0, width: 1920, height: 1080 }])).toEqual({ ...saved, x: 2000 })
  expect(usable(null, [SCREEN])).toBeNull()
})
