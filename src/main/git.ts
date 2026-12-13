import { execFile } from 'node:child_process'
import type { FileChange, GitInfo } from '../shared/types'

// git은 공백·특수 문자가 든 경로를 C 문자열처럼 따옴표로 감싼다
function unquote(path: string): string {
  if (!path.startsWith('"')) return path
  try {
    return JSON.parse(path) as string
  } catch {
    return path
  }
}

const count = (s: string): number | null => (/^\d+$/.test(s) ? Number(s) : null)

export function parseNumstat(out: string): FileChange[] {
  return out.split('\n').flatMap((line) => {
    const [added, deleted, ...path] = line.split('\t')
    return path.length ? [{ path: unquote(path.join('\t')), added: count(added), deleted: count(deleted) }] : []
  })
}

export function parseUntracked(porcelain: string): string[] {
  return porcelain.split('\n').filter((line) => line.startsWith('?? ')).map((line) => unquote(line.slice(3)))
}

// 셸을 거치지 않는다. 실패하면 null
function run(dir: string, ...args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    // GIT_OPTIONAL_LOCKS=0: 조회가 에이전트의 git 명령과 index.lock을 다투지 않게 한다
    const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
    execFile('git', ['-C', dir, '-c', 'core.quotepath=off', ...args], { timeout: 5000, env }, (err, stdout) => resolve(err ? null : stdout))
  })
}

export async function readGit(dir: string): Promise<GitInfo> {
  if ((await run(dir, 'rev-parse', '--is-inside-work-tree'))?.trim() !== 'true') return { isRepo: false, branch: null, changes: [] }
  const branch = (await run(dir, 'symbolic-ref', '--short', '-q', 'HEAD')) ?? (await run(dir, 'rev-parse', '--short', 'HEAD'))
  // 커밋이 없으면 diff가 실패해서 새 파일만 남는다
  const [numstat, status] = await Promise.all([run(dir, 'diff', '--numstat', 'HEAD'), run(dir, 'status', '--porcelain')])
  return {
    isRepo: true,
    branch: branch?.trim() || null,
    changes: [...parseNumstat(numstat ?? ''), ...parseUntracked(status ?? '').map((path) => ({ path, added: null, deleted: null }))],
  }
}
