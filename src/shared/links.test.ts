import { expect, test } from 'vitest'
import { isSafeExternalUrl } from './links'

test('http와 https만 통과시킨다', () => {
  expect(isSafeExternalUrl('https://example.com')).toBe(true)
  expect(isSafeExternalUrl('http://example.com/a?b=1')).toBe(true)
  expect(isSafeExternalUrl('file:///etc/passwd')).toBe(false)
  expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false)
  expect(isSafeExternalUrl('not a url')).toBe(false)
})
