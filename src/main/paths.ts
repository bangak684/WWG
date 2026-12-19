import { accessSync, constants, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { query } from '@anthropic-ai/claude-agent-sdk'

export const CLAUDE_MISSING = '이 Mac에서 Claude Code 실행 파일을 찾지 못했습니다. 터미널에서 claude --version을 확인한 뒤 설정 → 사용 CLI에서 새로고침하세요.'

// 자동 업데이트로 심볼릭 링크의 대상이 바뀌어도 설치된 명령 경로를 사용한다.
export function executablePath(command: string, dirs: string[]): string | undefined {
  const files = isAbsolute(command) ? [command] : command.includes('/') ? [] : dirs.map(dir => join(dir, command))
  return files.find(file => {
    try {
      if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return false
      accessSync(file, constants.X_OK)
      return true
    } catch {
      return false
    }
  })
}

// 세션, 연결 확인, 모델·한도 조회, 승인 검토가 모두 같은 경로를 거친다.
// 경로를 생략하면 SDK가 자체 실행 파일을 찾으므로 미설치 시에는 호출을 중단한다.
export function localClaudeQuery(run: typeof query, resolvePath: () => string | undefined): typeof query {
  return ({ prompt, options }) => {
    const pathToClaudeCodeExecutable = resolvePath()
    if (!pathToClaudeCodeExecutable) throw new Error(CLAUDE_MISSING)
    return run({ prompt, options: { ...options, pathToClaudeCodeExecutable } })
  }
}
