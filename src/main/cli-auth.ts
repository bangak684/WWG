import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { realpathSync, type Stats } from 'node:fs'
import { lstat, mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import type { CliCheck } from '../shared/cli'
import { cliCause } from '../shared/diagnostics'
import { codexHome } from './codex-home'
import { codexAdapter, codexProgram, launcherName } from './cli-paths'

type Kind = 'codex' | 'claude'
// 사용자 등록 Codex에는 프로필 변경만 추적하고 별도 인증 명령을 붙이지 않는다.
export type AuthTarget = { env: NodeJS.ProcessEnv; dataDir: string } &
  ({ kind: Kind; file: string } | { kind:'codex'; file?: never })
export type CliAuth = { auth: NonNullable<CliCheck['auth']>; authMessage?: string; validUntil?: number }

const unknown = (authMessage = '인증 상태 응답을 확인할 수 없습니다.'): CliAuth => ({ auth: 'unknown', authMessage })
const authenticated = (): CliAuth => ({ auth: 'authenticated', authMessage: 'CLI에서 로컬 인증 정보를 확인했습니다.' })
const login = (): CliAuth => ({ auth: 'login', authMessage: 'CLI에 로그인 정보가 없습니다.' })
const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').trim()

// Date.parse는 연도만 적은 글이나 존재하지 않는 날짜도 미래 시각으로 보정할 수 있다.
function loginExpiry(value: unknown) {
  if (typeof value !== 'string' ||
      !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)$/i.test(value)) return NaN
  if (new Date(value.slice(0,10)).getUTCDate() !== Number(value.slice(8,10))) return NaN
  return Date.parse(value)
}

// 출력에는 키 일부, 이메일, 조직 등이 들어갈 수 있다. 종료 코드와 명확한 상태 표시만 사용한다.
export function parseAuthStatus(kind: Kind, code: number, stdout: string, stderr: string, profile?: string): CliAuth {
  const status = kind === 'claude' ? stderr : stdout + '\n' + stderr
  const notice = cliCause(status)
  const denied = notice === 'auth' || status.split(/[\r\n]/).some(line => cliCause(line) === 'auth')
  if (['network','timeout','access','quota','missing'].includes(notice)) return unknown('인증 상태를 확인하지 못했습니다. 잠시 후 다시 확인하세요.')
  if (kind === 'claude') {
    try {
      const result = JSON.parse(plain(stdout))
      if (profile && result?.configDirectory != null &&
          (typeof result.configDirectory !== 'string' || !isAbsolute(result.configDirectory) || resolve(result.configDirectory) !== resolve(profile))) {
        return unknown('응답한 Claude 프로필이 연결 설정과 다릅니다.')
      }
      if (result?.error || (result?.authMethod != null &&
          (typeof result.authMethod !== 'string' || !result.authMethod.trim()))) return unknown()
      const method = result?.authMethod?.trim().toLowerCase()
      if (code === 0 && result?.loggedIn === true && method !== 'none' && !denied) {
        if (result.loginExpiresAt == null) return authenticated()
        const validUntil = loginExpiry(result.loginExpiresAt)
        return validUntil > Date.now() ? { ...authenticated(), validUntil } : unknown()
      }
      if (code === 1 && result?.loggedIn === false && (!method || method === 'none')) return login()
    } catch { /* 이전 CLI는 JSON 대신 도움말이나 오류를 표시할 수 있다. */ }
    return unknown()
  }
  // Codex는 정상 상태도 stderr에 쓴다. 코드 1은 설정 오류일 수도 있다.
  const output = plain(stdout + '\n' + stderr).split(/[\r\n]/).map(line => line.trim()).join('\n')
  if (/^(?:error\b|fatal\b|usage:|HTTP(?:\/[\d.]+)?\s+[45]\d\d\b)/im.test(output)) return unknown()
  const signedIn = /^(?:Logged in using (?:ChatGPT|(?:personal )?access token|Amazon Bedrock (?:API key|AWS access keys))|(?:Logged in using an API key|API key configured)(?: - .+)?)$/im.test(output)
  const signedOut = /^Not logged in\.?$/im.test(output)
  if (code === 0 && signedIn && !signedOut && !denied) return authenticated()
  if (code === 1 && signedOut && !signedIn) return login()
  return unknown()
}

function profilePath({ kind, env }: AuthTarget) {
  const home = env.HOME || homedir()
  return kind === 'codex' ? env.CODEX_HOME || join(home, '.codex') : env.CLAUDE_CONFIG_DIR || join(home, '.claude')
}

// 명시적 확인 때만 전용 홈을 준비한다. 처음 생성되는 공유 링크도 확인 전 기준에 포함한다.
export function prepareAuth(target?: AuthTarget) {
  if (!target || (target.file !== undefined && !isAbsolute(target.file))) return null
  const home = profilePath(target)
  if (!isAbsolute(home)) return null
  try {
    if (target.file && basename(target.file) !== target.kind && (target.kind !== 'codex' || !codexProgram(realpathSync(target.file)))) return null
    return target.kind === 'codex' ? codexHome(target.dataDir, target.env) : { home, env: target.env }
  } catch { return null }
}

const authVariables = {
  claude: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL',
    'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'ANTHROPIC_VERTEX_PROJECT_ID'],
  codex: ['OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_ORG_ID', 'OPENAI_PROJECT', 'CODEX_CONFIG'],
}
const stamp = (s: Stats) => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs]

// 목록을 새로 읽을 때 홈이나 공유 링크를 만들거나 인증 파일의 내용을 읽지 않는다.
export async function authKey(target: AuthTarget, activeHome?: string) {
  const { kind } = target
  const profile = profilePath(target)
  if (!isAbsolute(profile)) return
  const names = kind === 'codex' ? ['auth.json', 'config.toml'] : ['.credentials.json', 'settings.json']
  const homes = kind === 'codex' && activeHome ? [profile, activeHome] : [profile]
  const stamps = await Promise.all(homes.flatMap(home => names.map(name => join(home, name))).map(async file => {
    const entry = await lstat(file).catch(() => undefined)
    if (!entry) return
    if (!entry.isSymbolicLink()) return stamp(entry)
    return [stamp(entry), await stat(file).then(stamp).catch(() => undefined)]
  }))
  // 키체인만 쓰면 인증 파일이 없어도 프로필 링크의 대상은 바뀔 수 있다.
  const roots = await Promise.all(homes.map(home => realpath(home).catch(() => undefined)))
  // 인증 파일을 쓰지 않는 셸도 있다. 비교용 식별자에는 키나 주소 원문을 남기지 않는다.
  const namesForAuth = [...authVariables[kind], 'AWS_PROFILE', 'AWS_BEARER_TOKEN_BEDROCK', 'AWS_ACCESS_KEY_ID', 'AWS_SESSION_TOKEN']
  const identity = createHash('sha256').update(JSON.stringify(namesForAuth.map(key => target.env[key]))).digest('hex')
  return [kind, homes, roots, stamps, identity]
}

// 명시적인 연결 확인에서만 호출한다. 셸이나 실행기, 사용자 등록 인자로 상태 명령을 구성하지 않는다.
export async function checkAuth(target?: AuthTarget, profile?: ReturnType<typeof prepareAuth>, signal?: AbortSignal): Promise<CliAuth> {
  if (signal?.aborted) return unknown()
  if (profile === undefined) profile = prepareAuth(target)
  if (!target?.file) return unknown('이 실행 설정에서는 인증 상태를 별도로 확인할 수 없습니다.')
  if (!profile) return unknown('이 CLI의 인증 설정이나 실행 경로를 확인할 수 없습니다.')
  const { kind, file } = target
  try {
    const actual = await realpath(file)
    const executable = { path:file, actual }
    if (launcherName(executable) || codexAdapter(executable) || /^claude-code-acp(?:\.[cm]?js)?$/.test(basename(actual)) ||
        /\/node_modules\/(?:@[^/]+\/)?claude-code-acp\//.test(actual)) return unknown()
    if ((await stat(actual)).mode & 0o002) return unknown()
    const args = kind === 'codex' ? ['login', 'status'] : ['auth', 'status']
    const cwd = await mkdtemp(join(tmpdir(), 'wwg-auth-'))
    try {
      if (signal?.aborted) return unknown()
      return await new Promise<CliAuth>(resolve => {
        const child = execFile(file, args, {
          cwd, env: profile.env, signal, shell: false, encoding: 'utf8', timeout: 5_000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024,
        }, (error, stdout, stderr) => {
          if (signal?.aborted) return resolve(unknown())
          if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return resolve(unknown('인증 상태 응답이 너무 큽니다.'))
          if (error?.killed) return resolve(unknown('인증 상태 확인 시간이 초과되었습니다.'))
          if (error && typeof error.code !== 'number') return resolve(unknown())
          resolve(parseAuthStatus(kind, error ? Number(error.code) : 0, stdout, stderr, profile.home))
        })
        child.stdin?.end()
      })
    } finally {
      await rm(cwd, { recursive: true, force: true }).catch(() => {})
    }
  } catch {
    return unknown('이 CLI의 인증 설정이나 실행 경로를 확인할 수 없습니다.')
  }
}
