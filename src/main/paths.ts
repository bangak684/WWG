import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { channel } from 'node:diagnostics_channel'
import { ChildProcess } from 'node:child_process'
import { isAbsolute, join } from 'node:path'
import type { query } from '@anthropic-ai/claude-agent-sdk'
import { codexAdapter, launcherName, misplacedLauncher, museBody, pathDirs, safePath } from './cli-paths'

export const CLAUDE_MISSING = '이 Mac에서 Claude Code 실행 파일을 찾지 못했습니다. 터미널에서 claude --version을 확인한 뒤 하네스 관리에서 새로고침하세요.'

// 자동 업데이트로 심볼릭 링크의 대상이 바뀌어도 설치된 명령 경로를 사용한다.
export function executablePath(command: string, dirs: string[]): string | undefined {
  const file = findExecutable(command, dirs)
  return file?.muse === null ? undefined : file?.launch
}

export function findExecutable(command: string, dirs: string[]) {
  const files = isAbsolute(command) ? [command] : command.includes('/') ? [] : dirs.map(dir => join(dir, command))
  for (const file of files) {
    try {
      if (!safePath(file) || !statSync(file, { throwIfNoEntry: false })?.isFile()) continue
      accessSync(file, constants.X_OK)
      const actual = realpathSync(file)
      if (!safePath(actual)) continue
      if (misplacedLauncher({ path:file, actual })) return
      // 첫 실행기가 고장 나도 PATH 뒤에 있는 다른 사본으로 바꾸지 않는다.
      const muse = museBody(file, actual)
      // Muse는 $0의 폴더에서 버전을 읽는다. 별칭 옆의 다른 사본을 실행하지 않도록
      // 관리 화면에서 본체와 함께 검증한 런처를 실제 경로로 호출한다.
      return { path:file, actual, muse, launch:muse ? actual : file }
    } catch { /* 다음 PATH 항목을 확인한다. */ }
  }
}

// npx는 자식의 PATH 앞에 추가 경로를 넣는다. 로그인 셸에서 선택한 경로를
// 먼저 확정해야 어댑터가 프로젝트 안의 다른 codex를 본체로 사용하지 않는다.
export const CODEX_MISSING = 'Codex 본체를 찾지 못했습니다. CODEX_PATH와 실행 경로를 확인하세요.'
export function findCodexExecutable(env: NodeJS.ProcessEnv) {
  const file = findExecutable(env.CODEX_PATH || 'codex', pathDirs(env.PATH))
  if (file && file.muse === undefined && !launcherName(file) && !codexAdapter(file)) return file.path
}

export function codexExecutable(env: NodeJS.ProcessEnv) {
  const file = findCodexExecutable(env)
  if (!file) throw Object.assign(new Error(CODEX_MISSING), { code:'ENOENT' })
  return file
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
