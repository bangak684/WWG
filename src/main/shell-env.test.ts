import { expect, test } from 'vitest'
import { ENV_MARK, parseEnv } from './shell-env'

test('표식 사이의 NUL 구분 환경만 읽는다', () => {
  const out = `셸 인사말\n${ENV_MARK}PATH=/opt/homebrew/bin:/usr/bin\0LANG=ko_KR.UTF-8\0MULTI=a\nb=c\0${ENV_MARK}끝`
  expect(parseEnv(out)).toEqual({ PATH: '/opt/homebrew/bin:/usr/bin', LANG: 'ko_KR.UTF-8', MULTI: 'a\nb=c' })
})

test('표식이 없으면 null이다', () => {
  expect(parseEnv('PATH=/usr/bin')).toBeNull()
})
