import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, constants, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync } from 'node:fs'
import { chmod, copyFile, link, lstat, readdir, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import type { AgentSession } from './agents'

// Codex의 대화 목록은 history.jsonl 외에 sessions/와 SQLite에도 남는다.
// WWG가 띄우는 프로세스만 별도 홈을 쓰고, 로그인·사용자 설정만 원래 위치에서 참조한다.
const shared = [
  'auth.json', 'auth.lock', 'auth.json.lock', 'config.toml', 'AGENTS.md', 'AGENTS.override.md',
  'agents', 'skills', 'rules', 'plugins', 'prompts', 'hooks.json',
]
const unsafeHome = 'WWG 전용 Codex 기록 폴더를 확인할 수 없어 실행을 중단했습니다. 폴더 권한과 연결 경로를 확인하세요.'
const stateOverride = 'Codex 설정의 sqlite_home이 WWG와 기본 대화 목록을 연결할 수 있어 실행을 중단했습니다. Codex 설정에서 sqlite_home을 확인하세요.'
const metadata = (file: string) => lstatSync(file, { throwIfNoEntry: false })

function privateDir(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 })
  const stat = lstatSync(path)
  if (!stat.isDirectory() || stat.uid !== process.getuid?.()) throw new Error(unsafeHome)
  if (stat.mode & 0o077) chmodSync(path, 0o700)
}

function checkConfig(file: string) {
  if (!metadata(file)) return
  // 앱 서버 시작 시 config.toml의 저장 위치가 CODEX_SQLITE_HOME보다 우선한다.
  try {
    if (/^\s*["']?sqlite_home["']?\s*=/m.test(readFileSync(file, 'utf8'))) throw new Error(stateOverride)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

export function codexHome(dataDir: string, env: NodeJS.ProcessEnv) {
  const source = env.CODEX_HOME || join(env.HOME || homedir(), '.codex')
  if (!isAbsolute(source) || !isAbsolute(dataDir)) throw new Error(unsafeHome)
  const original = resolve(source)
  // 로그인 셸의 CODEX_HOME을 바꾼 경우 이전 계정의 링크나 기록을 재사용하지 않는다.
  const profile = createHash('sha256').update(original).digest('hex').slice(0, 16)
  const root = join(dataDir, 'codex-home')
  const home = join(root, profile)
  try {
    if (original === root || original.startsWith(root + '/')) throw new Error(unsafeHome)
    privateDir(root)
    privateDir(home)
    if (metadata(original) && realpathSync(original) === realpathSync(home)) throw new Error(unsafeHome)
    privateDir(join(home, 'sessions'))
    privateDir(join(home, 'archived_sessions'))
    for (const name of readdirSync(home)) {
      if (!/^(?:(?:state|logs)_\d+\.sqlite(?:-wal|-shm)?|(?:history|session_index)\.jsonl)$/.test(name)) continue
      const stat = metadata(join(home, name))
      if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error(unsafeHome)
    }
    for (const name of shared) {
      const target = join(original, name)
      const file = join(home, name)
      const current = metadata(file)
      if (current?.isSymbolicLink()) {
        if (readlinkSync(file) !== target) throw new Error(unsafeHome)
      } else if (!current && metadata(target)) {
        symlinkSync(target, file)
      }
    }
    checkConfig(join(home, 'config.toml'))
  } catch (err) {
    if (err instanceof Error && err.message === stateOverride) throw err
    throw new Error(unsafeHome)
  }
  const child: NodeJS.ProcessEnv = { ...env, CODEX_HOME: home, CODEX_SQLITE_HOME: home }
  // 터미널이나 다른 Codex에서 WWG를 열어도 부모 대화에 연결하지 않는다.
  delete child.CODEX_THREAD_ID
  delete child.CODEX_SESSION_ID
  delete child.CODEX_TOOL_CALL_ID
  let config: unknown
  try { config = JSON.parse(env.CODEX_CONFIG || '{}') } catch { throw new Error('CODEX_CONFIG 설정의 JSON 형식을 확인하세요.') }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('CODEX_CONFIG 설정에는 JSON 객체가 필요합니다.')
  child.CODEX_CONFIG = JSON.stringify({ ...config, sqlite_home: home })
  return { env: child, home, original }
}

// rollout 파일명과 저장 날짜는 Codex의 UUIDv7에서 구한다. 시간대가 달라진 경우도 포함한다.
// 전체 CLI 기록을 열거하거나 대화 본문을 파싱하지 않는다.
function dates(id: string) {
  const timestamp = parseInt(id.replaceAll('-', '').slice(0, 12), 16)
  return [0, -1, 1].map(delta => new Date(timestamp + delta * 86400000).toISOString().slice(0, 10).replaceAll('-', '/'))
}

async function rollout(root: string, id: string, includeArchived = false) {
  const paths = dates(id).map(date => ['sessions', ...date.split('/')])
  if (includeArchived) paths.push(['archived_sessions'])
  search: for (const path of paths) {
    let dir = root
    for (const part of path) {
      dir = join(dir, part)
      const entry = metadata(dir)
      if (!entry) continue search
      if (!entry.isDirectory()) throw new Error(unsafeHome)
    }
    const match = (await readdir(dir)).filter(name =>
      /^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-[a-f0-9-]{36}\.jsonl(?:\.zst)?$/i.test(name) &&
      (name.endsWith('-' + id + '.jsonl') || name.endsWith('-' + id + '.jsonl.zst'))
    ).sort()[0]
    if (match) {
      const file = join(dir, match)
      const stat = await lstat(file)
      if (!stat.isFile() || stat.nlink !== 1) throw new Error(unsafeHome)
      return { file, date: match.slice(8, 18).replaceAll('-', '/'), name: match, stat }
    }
  }
}

// 기존 WWG 색인에서 선택한 한 건만 처음 열 때 가져온다. 이후에는 전용 사본이 우선이다.
// 기본 앱의 DB, 다른 스레드, 원본 파일 및 보관 상태는 수정하지 않는다.
export async function importCodexSession({ home, original }: ReturnType<typeof codexHome>, row: AgentSession) {
  const id = row.sessionId
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) return
  if (await rollout(home, id) || row.codexLocal) return
  const source = await rollout(original, id, true)
  if (!source) return
  let dir = join(home, 'sessions')
  for (const part of source.date.split('/')) {
    dir = join(dir, part)
    privateDir(dir)
  }
  const tmp = join(dir, '.wwg-' + randomUUID())
  try {
    await copyFile(source.file, tmp, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL)
    const after = await lstat(source.file)
    if (source.stat.ino !== after.ino || source.stat.mtimeMs !== after.mtimeMs || source.stat.size !== after.size) {
      throw new Error('복사 중 원본 대화가 변경되었습니다. 기존 Codex 작업을 마치고 다시 열어 주세요.')
    }
    await chmod(tmp, 0o600)
    // 완성된 사본만 공개한다. 두 창에서 동시에 열어도 먼저 쓰기 시작한 기록을 덮지 않는다.
    await link(tmp, join(dir, source.name)).catch(err => { if (err.code !== 'EEXIST') throw err })
  } finally {
    await unlink(tmp).catch(() => {})
  }
}
