import { accessSync, constants, statSync } from 'node:fs'
import { channel } from 'node:diagnostics_channel'
import { ChildProcess } from 'node:child_process'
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

// SDK의 프로세스 실행과 종료 방식은 그대로 둔다. query 호출 동안 이 실행 파일로
// 생성된 자식만 연결한다. 비동기 실행 등으로 식별하지 못하면 앱 합계만 제공한다.
const localPids = new WeakMap<object, number>()
export function localClaudePid(run: object) {
  return localPids.get(run)
}

// 세션, 연결 확인, 모델·한도 조회, 승인 검토가 모두 같은 경로를 거친다.
// 경로를 생략하면 SDK가 자체 실행 파일을 찾으므로 미설치 시에는 호출을 중단한다.
export function localClaudeQuery(run: typeof query, resolvePath: () => string | undefined): typeof query {
  return ({ prompt, options }) => {
    const pathToClaudeCodeExecutable = resolvePath()
    if (!pathToClaudeCodeExecutable) throw new Error(CLAUDE_MISSING)
    const events = channel('child_process')
    const created: ChildProcess[] = []
    const track = (event: unknown) => {
      if (event && typeof event === 'object' && 'process' in event && event.process instanceof ChildProcess) created.push(event.process)
    }
    events.subscribe(track)
    try {
      const result = run({ prompt, options: { ...options, pathToClaudeCodeExecutable } })
      const child = created.find(p => p.pid && p.spawnfile === pathToClaudeCodeExecutable)
      if (child?.pid && result) {
        localPids.set(result, child.pid)
        child.once('exit', () => localPids.delete(result))
      }
      return result
    } finally { events.unsubscribe(track) }
  }
}
