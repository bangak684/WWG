import { expect, test } from 'vitest'
import { packagedClaudePath } from './paths'

test('asar 밖에 풀린 실행 파일을 가리킨다', () => {
  expect(packagedClaudePath('/Applications/WWG.app/Contents/Resources'))
    .toBe('/Applications/WWG.app/Contents/Resources/app.asar.unpacked/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude')
})
