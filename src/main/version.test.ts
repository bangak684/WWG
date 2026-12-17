import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { WWG_VERSION } from '../shared/version'

test('WWG가 알리는 버전과 패키지 및 잠금 파일의 앱 버전이 일치한다', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
  const lock = JSON.parse(readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8'))
  expect(WWG_VERSION).toBe(manifest.version)
  expect(lock.version).toBe(WWG_VERSION)
  expect(lock.packages[''].version).toBe(WWG_VERSION)
})
