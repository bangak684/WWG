import { readFileSync } from 'node:fs'
import { CLAUDE_PAUSED } from '../shared/types'
import { expect, test } from 'vitest'
import { packagedClaudePath } from './paths'

test('asar 밖에 풀린 실행 파일을 가리킨다', () => {
  expect(packagedClaudePath('/Applications/WWG.app/Contents/Resources'))
    .toBe('/Applications/WWG.app/Contents/Resources/app.asar.unpacked/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude')
})

test('Claude 실행 중지 상태와 배포본의 실행 파일 제외 규칙이 일치한다', () => {
  const config = readFileSync(new URL('../../electron-builder.yml', import.meta.url), 'utf8')
  const excludesCli = config.includes("'!node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/**'")
  expect(excludesCli).toBe(CLAUDE_PAUSED)
})
