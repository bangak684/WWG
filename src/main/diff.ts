import { execFile } from 'node:child_process'
import { parseDiff } from '../shared/diff'
import type { FileDiff } from '../shared/types'
import { parseNumstat, parseUntracked } from './git'

const MAX_BYTES = 4 * 1024 * 1024

// 셸을 거치지 않는다. --no-index는 차이가 있으면 1로 끝나서 okCodes로 받는다.
// 출력이 너무 크면 받은 데까지만 쓰고 cut을 켠다. 그 밖의 실패는 null
function run(dir: string, args: string[], okCodes: number[] = [0]): Promise<{ out: string; cut: boolean } | null> {
  return new Promise((resolve) => {
    // GIT_OPTIONAL_LOCKS=0: 조회가 에이전트의 git 명령과 index.lock을 다투지 않게 한다
    const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
    execFile('git', ['-C', dir, '-c', 'core.quotepath=off', ...args], { timeout: 5000, env, maxBuffer: MAX_BYTES }, (err, stdout) => {
      if (!err) return resolve({ out: stdout, cut: false })
      const e = err as NodeJS.ErrnoException & { code?: unknown; killed?: boolean }
      if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || e.killed) {
        // 마지막 줄은 중간에 잘렸을 수 있어서 버린다
        return resolve(stdout ? { out: stdout.slice(0, stdout.lastIndexOf('\n') + 1), cut: true } : null)
      }
      resolve(typeof e.code === 'number' && okCodes.includes(e.code) ? { out: stdout, cut: false } : null)
    })
  })
}

const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv']

// path는 화면에서 온 값이라 믿지 않는다. 지금 변경 목록(저장소 맨 위 기준 경로)에 있는 것만 읽는다
export async function readDiff(dir: string, path: string): Promise<FileDiff> {
  const gone: FileDiff = { path, status: 'gone', lines: [], truncated: false }
  const top = (await run(dir, ['rev-parse', '--show-toplevel']))?.out.trim()
  if (!top) return gone
  const [numstat, status] = await Promise.all([run(top, ['diff', '--numstat', 'HEAD']), run(top, ['status', '--porcelain'])])
  let result: { out: string; cut: boolean } | null
  if (parseNumstat(numstat?.out ?? '').some((c) => c.path === path)) {
    // literal: 경로의 *, ? 같은 글자를 패턴으로 읽지 않는다
    result = await run(top, ['diff', ...DIFF_FLAGS, 'HEAD', '--', `:(literal)${path}`])
  } else if (parseUntracked(status?.out ?? '').includes(path)) {
    if (path.endsWith('/')) return { path, status: 'folder', lines: [], truncated: false }
    // 새 파일은 빈 파일과 비교한다. 심볼릭 링크는 git이 링크 자체(가리키는 경로)를 보여 준다
    result = await run(top, ['diff', '--no-index', ...DIFF_FLAGS, '--', '/dev/null', path], [0, 1])
  } else {
    return gone
  }
  if (!result) throw new Error('diff를 읽지 못했습니다')
  const { binary, lines, truncated } = parseDiff(result.out)
  return { path, status: binary ? 'binary' : 'text', lines, truncated: truncated || result.cut }
}
