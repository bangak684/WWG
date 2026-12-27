import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, constants, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { chmod, copyFile, link, lstat, readdir, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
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
    const stat = statSync(file)
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error(unsafeHome)
    const config = readFileSync(file, 'utf8')
    // 큰따옴표로 묶인 TOML 키에는 유니코드 이스케이프를 쓸 수 있다.
    for (const match of config.matchAll(/^[ \t\ufeff]*(?:sqlite_home|'sqlite_home'|"([^"\r\n]*)")[ \t]*=/gm)) {
      const key = match[1]?.replace(/\\(?:u00|U000000)([a-fA-F0-9]{2})/g,
        (_, hex:string) => String.fromCharCode(parseInt(hex, 16)))
      if (key === undefined || key === 'sqlite_home') throw new Error(stateOverride)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

// 아직 첫 로그인 전이라 원본 폴더가 없을 때도 기존 상위 링크를 해석한다.
function directoryTarget(dir: string): string {
  const tail: string[] = []
  while (!metadata(dir)) {
    if (dirname(dir) === dir) throw new Error(unsafeHome)
    tail.unshift(basename(dir))
    dir = dirname(dir)
  }
  if (!statSync(dir).isDirectory()) throw new Error(unsafeHome)
  return join(realpathSync(dir), ...tail)
}

const profileId = (path: string) => createHash('sha256').update(path).digest('hex').slice(0, 16)

// 기존 기록 경로는 유지하되 같은 별칭이 다른 계정을 가리키면 새 기록 폴더를 쓴다.
function profileHome(root: string, source: string, actual: string) {
  const legacy = join(root, profileId(source))
  privateDir(legacy)
  const marker = join(legacy, '.wwg-origin')
  const origin = profileId(actual)
  const current = metadata(marker)
  if (!current) {
    writeFileSync(marker, origin, { flag:'wx', mode:0o600 })
    return legacy
  }
  if (!current.isFile() || current.nlink !== 1 || current.size !== 16) throw new Error(unsafeHome)
  const saved = readFileSync(marker, 'utf8')
  if (!/^[a-f0-9]{16}$/.test(saved)) throw new Error(unsafeHome)
  if (saved === origin) return legacy
  const home = join(root, profileId(source + '\0' + actual))
  privateDir(home)
  return home
}

export function codexHome(dataDir: string, env: NodeJS.ProcessEnv) {
  const source = env.CODEX_HOME || join(env.HOME || homedir(), '.codex')
  if (!isAbsolute(source) || !isAbsolute(dataDir)) throw new Error(unsafeHome)
  let config: unknown
  try { config = JSON.parse(env.CODEX_CONFIG || '{}') } catch { throw new Error('CODEX_CONFIG 설정의 JSON 형식을 확인하세요.') }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('CODEX_CONFIG 설정에는 JSON 객체가 필요합니다.')
  const requested = resolve(source)
  const root = resolve(dataDir, 'codex-home')
  let home: string, original: string
  try {
    const actual = directoryTarget(requested)
    const storage = directoryTarget(root)
    if (actual === storage || actual.startsWith(storage + '/') || requested === root || requested.startsWith(root + '/')) throw new Error(unsafeHome)
    original = actual
    privateDir(root)
    home = profileHome(root, requested, actual)
    privateDir(join(home, 'sessions'))
    // 새 대화는 rollout 조회를 거치지 않는다. 날짜 경계의 기존 폴더만 따라가며 링크를 거절한다.
    for (const date of sessionDates(Date.now())) existingDirectory(home, ['sessions', ...date.split('/')])
    privateDir(join(home, 'archived_sessions'))
    if (metadata(join(home, 'generated_images'))) privateDir(join(home, 'generated_images'))
    for (const name of readdirSync(home)) {
      if (!/^(?:(?:state|logs)_\d+\.sqlite(?:-wal|-shm|-journal)?|(?:history|session_index)\.jsonl)$/.test(name)) continue
      const stat = metadata(join(home, name))
      if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error(unsafeHome)
    }
    for (const name of shared) {
      const target = join(original, name)
      const file = join(home, name)
      const current = metadata(file)
      if (current?.isSymbolicLink()) {
        const existing = readlinkSync(file)
        if (existing === target) continue
        if (existing !== join(requested, name) || directoryTarget(requested) !== original) throw new Error(unsafeHome)
        // 예전 전용 홈에서 원본의 별칭을 따르던 링크도 이 계정에 고정한다.
        const tmp = join(home, '.wwg-' + randomUUID())
        symlinkSync(target, tmp)
        try { renameSync(tmp, file) }
        catch (err) { unlinkSync(tmp); throw err }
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
  child.CODEX_CONFIG = JSON.stringify({ ...config, sqlite_home: home })
  return { env: child, home, original }
}

// rollout 파일명과 저장 날짜는 Codex의 UUIDv7에서 구한다. 시간대가 달라진 경우도 포함한다.
// 전체 CLI 기록을 열거하거나 대화 본문을 파싱하지 않는다.
function sessionDates(timestamp: number) {
  return [0, -1, 1].map(delta => new Date(timestamp + delta * 86400000).toISOString().slice(0, 10).replaceAll('-', '/'))
}

function existingDirectory(root: string, parts: string[]) {
  let dir = root
  for (const part of parts) {
    dir = join(dir, part)
    const entry = metadata(dir)
    if (!entry) return
    if (!entry.isDirectory()) throw new Error(unsafeHome)
  }
  return dir
}

async function rollout(root: string, id: string, includeArchived = false) {
  const timestamp = parseInt(id.replaceAll('-', '').slice(0, 12), 16)
  const paths = sessionDates(timestamp).map(date => ['sessions', ...date.split('/')])
  if (includeArchived) paths.push(['archived_sessions'])
  for (const path of paths) {
    const dir = existingDirectory(root, path)
    if (!dir) continue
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
  if (await rollout(home, id, true) || row.codexLocal) return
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
