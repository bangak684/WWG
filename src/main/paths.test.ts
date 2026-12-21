import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { expect, test, vi } from 'vitest'
import type { query } from '@anthropic-ai/claude-agent-sdk'
import { CLAUDE_MISSING, localClaudePid, localClaudeQuery } from './paths'

test('Claude 실행 직전에 설치 경로를 확인하고 경로가 없으면 SDK를 호출하지 않는다', () => {
  const sdk = vi.fn<typeof query>()
  const path = vi.fn<() => string | undefined>()
    .mockReturnValueOnce('/Users/test/.local/bin/claude')
    .mockReturnValueOnce('/opt/homebrew/bin/claude')
  const run = localClaudeQuery(sdk, path)
  const options = { cwd: '/project', env: { PATH: '/usr/bin' }, pathToClaudeCodeExecutable: '/old/claude' }
  run({ prompt: '질문', options })
  expect(sdk).toHaveBeenLastCalledWith({ prompt: '질문', options: { ...options, pathToClaudeCodeExecutable: '/Users/test/.local/bin/claude' } })
  expect(options.pathToClaudeCodeExecutable).toBe('/old/claude')
  run({ prompt: '검토' })
  expect(sdk).toHaveBeenLastCalledWith({ prompt: '검토', options: { pathToClaudeCodeExecutable: '/opt/homebrew/bin/claude' } })
  expect(() => run({ prompt: '실행 불가' })).toThrow(CLAUDE_MISSING)
  expect(sdk).toHaveBeenCalledTimes(2)
})

test('배포본은 플랫폼별 Claude 실행 파일을 모두 제외한다', () => {
  const config = readFileSync(new URL('../../electron-builder.yml', import.meta.url), 'utf8')
  expect(config).toContain("'!node_modules/@anthropic-ai/claude-agent-sdk-*/**'")
  expect(config.split('asarUnpack:')[1]).not.toContain('claude-agent-sdk')
})

test('Claude의 실행 파일만 추적하고 SDK가 연 다른 명령과 종료한 PID를 표시하지 않는다', async () => {
  const run = localClaudeQuery(() => {
    spawn('/usr/bin/true')
    return spawn(process.execPath, ['-e', 'setTimeout(() => {}, 75)']) as unknown as ReturnType<typeof query>
  }, () => process.execPath)
  const result = run({ prompt: '로컬 진단' })
  const child = result as unknown as ReturnType<typeof spawn>
  expect(localClaudePid(result)).toBe(child.pid)
  expect(child.pid).toBeGreaterThan(0)
  await vi.waitFor(() => expect(localClaudePid(result)).toBeUndefined())
})
