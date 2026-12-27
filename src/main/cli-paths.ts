import { accessSync, constants, lstatSync, readFileSync, realpathSync, statSync, type Stats } from 'node:fs'
import { basename, delimiter, dirname, isAbsolute, join, normalize } from 'node:path'
import { agentCatalog } from '../shared/agent-catalog'
import { codexRunner, isCodexCli, type AgentInput } from '../shared/agents'
import type { CliInstallation } from '../shared/cli'

export type CliFile = { path: string; actual: string; fingerprint: string }
export const safePath = (s: string) => isAbsolute(s) && !/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(s)
export const pathDirs = (path = '') => [...new Set(path.split(delimiter).filter(safePath).map(normalize))]
export const cleanVersion = (s: unknown): s is string => typeof s === 'string' && s.length <= 71 &&
  /^\d+(?:\.\d+)+(?:-[\w.-]+)?(?:\+[\w.-]+)?(?:_\d+)?$/.test(s)
export const fingerprint = (actual: string, st: Stats) =>
  [actual, st.dev, st.ino, st.mtimeMs, st.ctimeMs, st.size].join(':')

export function runnerOf(file: Pick<CliFile, 'path' | 'actual'>): CliInstallation['runner'] {
  for (const path of [file.path, file.actual]) {
    const name = basename(path)
    if (name === 'npx' || name === 'npx-cli.js') return 'npx'
    if (name === 'uvx') return 'uvx'
  }
}

// 화면의 runner 필드는 npx와 uvx만 받는다. 이외의 실행기도 본체 버전이나
// 업데이트 권한의 근거로 사용하지 않는다.
export function launcherName(file: Pick<CliFile, 'path' | 'actual'>) {
  return runnerOf(file) ?? [file.path, file.actual].map(path => basename(path)).find(name =>
    /^(?:npm|npm-cli\.js|pnpm(?:\.cjs)?|bunx?|yarn(?:\.js)?|uv|node|python(?:\d+(?:\.\d+)?)?)$/.test(name))
}

const bodyCommands = new Set(['dsh', ...agentCatalog.filter(row => row.preset).map(row => row.command)])

// 공용 실행기를 하네스의 고정 명령 이름으로 연결해도 ‘acp’, ‘usage’ 등의
// 하네스 인자가 실행할 패키지 이름으로 전달되어서는 안 된다.
export function misplacedLauncher(file: Pick<CliFile, 'path' | 'actual'>) {
  return bodyCommands.has(basename(file.path)) && !!launcherName(file)
}

export function codexProgram(path: string) {
  return basename(path) === 'codex' || /\/node_modules\/@openai\/codex\/bin\/codex\.[cm]?js$/.test(path)
}

// WWG가 제공하는 고정 버전 어댑터의 설치와 본체 관리를 구분한다.
export function codexBridge(def: Pick<AgentInput, 'id' | 'command' | 'args'>) {
  return def.id === 'codex' && basename(def.command) === 'npx' && def.args.length === 2 && def.args[0] === '-y' &&
    /^@(?:agentclientprotocol|zed-industries)\/codex-acp@\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(def.args[1])
}

export function codexAdapter(file: Pick<CliFile, 'path' | 'actual'>) {
  return [file.path, file.actual].some(path => /^codex-acp(?:\.[cm]?js)?$/.test(basename(path)) ||
    /\/node_modules\/(?:@(?:agentclientprotocol|zed-industries)\/)?codex-acp\//.test(path))
}

// 사용자 등록 실행기도 본체를 고정하고 기록은 분리한다. 설치 관리 권한은 따로 판단한다.
export function usesCodexAdapter(file: Pick<CliFile, 'path' | 'actual'>, args: string[]) {
  return codexAdapter(file) || codexRunner(file.path, args) || codexRunner(file.actual, args)
}

// 실제 세션과 연결 확인은 같은 실행 경로와 프로필을 사용한다.
export function codexLaunch(def: Pick<AgentInput, 'id' | 'command' | 'args'>,
  file: Pick<CliFile, 'path' | 'actual'>, args = def.args) {
  if (usesCodexAdapter(file, args)) return 'adapter'
  if (isCodexCli(def) || codexProgram(file.actual)) return 'body'
}

// Muse 런처는 버전 파일에 맞는 본체가 없으면 내려받을 수 있다. 설치 확인,
// 목록과 실제 실행 모두 링크가 가리키는 런처 옆의 파일만 검사한다.
// undefined는 일반 실행 파일, null은 본체를 확인하지 못한 런처다.
export function museBody(path: string, actual: string) {
  if (basename(path) !== 'muse' && basename(actual) !== 'muse') return
  try {
    const launcher = lstatSync(actual)
    if (!launcher.isFile() || launcher.size > 256 * 1024) return
    const body = readFileSync(actual, 'utf8')
    if (!body.includes('MUSE_LAUNCHER_INSTALL:-0') || !body.includes('update_binary "$dir"') || !body.includes('muse-stable')) return
    const manifest = join(dirname(actual), '.muse-version')
    const meta = lstatSync(manifest)
    if (!meta.isFile() || meta.size > 1024) return null
    const version = readFileSync(manifest, 'utf8').trim()
    if (!cleanVersion(version)) return null
    const binary = join(dirname(actual), 'muse-bin-' + version)
    const target = realpathSync(binary)
    if (!safePath(target) || launcherName({ path:binary, actual:target })) return null
    const stat = statSync(target)
    if (!stat.isFile() || (stat.dev === launcher.dev && stat.ino === launcher.ino)) return null
    accessSync(binary, constants.X_OK)
    return { version, binary: { path:binary, actual:target, fingerprint:fingerprint(target, stat) } }
  } catch { return null }
}
