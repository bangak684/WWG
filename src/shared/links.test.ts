import { expect, test } from 'vitest'
import { isSafeExternalUrl } from './links'

test('http와 https만 통과시킨다', () => {
  expect(isSafeExternalUrl('https://example.com')).toBe(true)
  expect(isSafeExternalUrl('http://example.com/a?b=1')).toBe(true)
  expect(isSafeExternalUrl('file:///etc/passwd')).toBe(false)
  expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false)
  expect(isSafeExternalUrl('not a url')).toBe(false)
})

test('브라우저로 넘기는 주소의 스킴, 구분자, 로그인 정보를 확인한다', () => {
  for (const url of ['http://localhost:5173/', 'https://한글.example/경로?x=3#section', 'http://[::1]:4000/']) {
    expect(isSafeExternalUrl(url)).toBe(true)
  }
  for (const url of ['https:example.com', '//example.com', 'https:///bad', 'https://x\\bad', 'https://name:secret@example.org', 'https://a\n.example.org', 'mailto:test@example.org']) {
    expect(isSafeExternalUrl(url)).toBe(false)
  }
})

test('리소스 링크의 이름은 새 마크다운으로 해석하지 않고 URI를 보호한다', async () => {
  const { resourceLink } = await import('./links')
  expect(resourceLink({type: 'resource_link', uri: 'javascript:bad'})).toBeNull()
  expect(resourceLink({type: 'resource_link', uri: 'file://server/secret'})).toBeNull()
  expect(resourceLink({type: 'resource_link', uri: 'file:///Users/test.txt', name: '이름](https://other)'})).toBe('[이름\\](https://other)](<file:///Users/test.txt>)')
  expect(resourceLink({type: 'resource', resource: { uri: 'https://example.org/docs#p1' }})).toBe('[https://example.org/docs#p1](<https://example.org/docs#p1>)')
})
