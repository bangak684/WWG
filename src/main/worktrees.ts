import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'

// WWG가 만든 워크트리 하나. path는 워크트리의 맨 위, cwd는 세션이 도는 폴더(작업공간이 저장소의 하위 폴더면 그 자리)
export type WorktreeRecord = { workspace: string; path: string; cwd: string; branch: string; createdAt: number }
export type Git = (dir: string, args: string[]) => Promise<string>

export const NOT_A_REPO = 'git 저장소가 아니어서 워크트리를 만들 수 없습니다.'
export const NO_COMMIT = '커밋이 하나도 없는 저장소는 워크트리를 만들 수 없습니다.'

// 셸을 거치지 않는다. 실패하면 git의 오류 글로 거절한다
export const git: Git = (dir, args) =>
  new Promise((resolve, reject) => {
    execFile('git', ['-C', dir, ...args], { timeout: 30_000 }, (err, stdout, stderr) => (err ? reject(new Error(stderr.trim() || err.message)) : resolve(stdout)))
  })

const pad = (n: number) => String(n).padStart(2, '0')

// 예: 1213-1604-a1b2. 브랜치는 wwg/<이름>
export function worktreeName(now: Date, suffix: string): string {
  return `${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}-${suffix}`
}

// 워크트리는 작업공간 밖(앱의 데이터 폴더)에 둔다. 저장소 안에 두면 원래 폴더의 "변경된 파일"에 잡힌다
export async function createWorktree(workspace: string, deps: { root: string; git: Git; now: number; suffix?: string }): Promise<WorktreeRecord> {
  const top = (await deps.git(workspace, ['rev-parse', '--show-toplevel']).catch(() => Promise.reject(new Error(NOT_A_REPO)))).trim()
  await deps.git(top, ['rev-parse', '--verify', '--quiet', 'HEAD']).catch(() => Promise.reject(new Error(NO_COMMIT)))
  const name = worktreeName(new Date(deps.now), deps.suffix ?? randomBytes(2).toString('hex'))
  const path = join(deps.root, `${basename(top)}-${createHash('sha1').update(top).digest('hex').slice(0, 8)}`, name)
  const branch = `wwg/${name}`
  mkdirSync(dirname(path), { recursive: true })
  await deps.git(top, ['worktree', 'add', '-b', branch, path, 'HEAD'])
  // git은 실제 경로를 돌려준다(/tmp → /private/tmp). 하위 폴더 위치는 실제 경로끼리 비교한다
  const rel = relative(top, realpathSync(workspace))
  const cwd = rel ? join(path, rel) : path
  mkdirSync(cwd, { recursive: true }) // 추적되지 않은 파일만 있던 하위 폴더는 워크트리에 없다
  return { workspace, path, cwd, branch, createdAt: deps.now }
}

export type RemoveHooks = { git: Git; confirm: (message: string) => Promise<boolean>; beforeRemove: () => Promise<void> }

// 확인 창에서 취소하면 null. 병합되지 않은 브랜치는 지우지 않는다(git branch -d)
export async function removeWorktree(rec: WorktreeRecord, hooks: RemoveHooks): Promise<string | null> {
  const exists = existsSync(rec.path)
  const dirty = exists && (await hooks.git(rec.path, ['status', '--porcelain']).catch(() => '')).trim() !== ''
  if (dirty && !(await hooks.confirm(`워크트리 ${rec.branch}에 커밋하지 않은 변경이 있습니다. 지우면 그 변경은 사라집니다.`))) return null
  await hooks.beforeRemove()
  if (exists) await hooks.git(rec.workspace, ['worktree', 'remove', ...(dirty ? ['--force'] : []), rec.path])
  else await hooks.git(rec.workspace, ['worktree', 'prune']).catch(() => '')
  try {
    await hooks.git(rec.workspace, ['branch', '-d', rec.branch])
    return `워크트리와 브랜치 ${rec.branch}를 지웠습니다.`
  } catch {
    return `워크트리를 지웠습니다. 브랜치 ${rec.branch}는 병합되지 않은 커밋이 있어 남겼습니다.`
  }
}

export type WorktreeStore = { list(workspace: string): WorktreeRecord[]; find(path: string): WorktreeRecord | undefined; add(rec: WorktreeRecord): void; remove(path: string): void }

const isRecord = (v: unknown): v is WorktreeRecord => {
  const r = v as Record<string, unknown> | null
  return typeof r === 'object' && r !== null && ['workspace', 'path', 'cwd', 'branch'].every((k) => typeof r[k] === 'string') && typeof r.createdAt === 'number'
}

// 파일 내용: {"worktrees": [...]}. 디스크에서 사라진 워크트리는 목록에 나오지 않는다
export function createWorktreeStore(file: string): WorktreeStore {
  let records: WorktreeRecord[] | null = null
  const all = (): WorktreeRecord[] => {
    if (records) return records
    try {
      const list = (JSON.parse(readFileSync(file, 'utf8')) as { worktrees?: unknown }).worktrees
      records = Array.isArray(list) ? list.filter(isRecord) : []
    } catch {
      records = []
    }
    return records
  }
  const save = (next: WorktreeRecord[]) => {
    records = next
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(`${file}.tmp`, JSON.stringify({ worktrees: next }, null, 2))
    renameSync(`${file}.tmp`, file)
  }
  return {
    list: (workspace) => all().filter((r) => r.workspace === workspace && existsSync(r.path)),
    find: (path) => all().find((r) => r.path === path),
    add: (rec) => save([...all().filter((r) => r.path !== rec.path), rec]),
    remove: (path) => save(all().filter((r) => r.path !== path)),
  }
}
