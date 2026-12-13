import { expect, test } from 'vitest'
import { imageProblem, isImages, MAX_IMAGE_BYTES, MAX_IMAGES } from './attachments'

test('받는 이미지 형식과 크기, 장수를 확인한다', () => {
  expect(imageProblem({ type: 'image/png', size: 1000 }, 0)).toBeNull()
  expect(imageProblem({ type: 'image/webp', size: MAX_IMAGE_BYTES }, MAX_IMAGES - 1)).toBeNull()
  expect(imageProblem({ type: 'image/tiff', size: 1000 }, 0)).toContain('PNG')
  expect(imageProblem({ type: 'image/png', size: MAX_IMAGE_BYTES + 1 }, 0)).toContain('5MB')
  expect(imageProblem({ type: 'image/png', size: 1000 }, MAX_IMAGES)).toContain(`${MAX_IMAGES}장`)
})

test('화면에서 온 이미지 목록의 모양을 검사한다', () => {
  const ok = { mediaType: 'image/png', data: 'aGVsbG8=' }
  expect(isImages([ok])).toBe(true)
  expect(isImages([])).toBe(true)
  expect(isImages('x')).toBe(false)
  expect(isImages([{ ...ok, mediaType: 'text/html' }])).toBe(false)
  expect(isImages([{ ...ok, data: '<script>' }])).toBe(false)
  expect(isImages([{ ...ok, data: 'A'.repeat(Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 4) }])).toBe(false)
  expect(isImages(Array(MAX_IMAGES + 1).fill(ok))).toBe(false)
})
