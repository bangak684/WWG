import { execFile } from 'node:child_process'
import type { Stats } from 'node:fs'
import { lstat, mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import type { CliCheck } from '../shared/cli'
import { codexHome } from './codex-home'

type Kind = 'codex' | 'claude'
export type AuthTarget = { kind: Kind; file: string; env: NodeJS.ProcessEnv; dataDir: string }
export type CliAuth = { auth: NonNullable<CliCheck['auth']>; authMessage?: string }

const unknown = (authMessage = '인증 상태 응답을 확인할 수 없습니다.'): CliAuth => ({ auth: 'unknown', authMessage })
const authenticated = (): CliAuth => ({ auth: 'authenticated', authMessage: 'CLI에서 로컬 인증 정보를 확인했습니다.' })
const login = (): CliAuth => ({ auth: 'login', authMessage: 'CLI에 로그인 정보가 없습니다.' })
const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').trim()

// 출력에는 키 일부, 이메일, 조직 등이 들어갈 수 있다. 종료 코드와 명확한 상태 표시만 사용한다.
export function parseAuthStatus(kind: Kind, code: number, stdout: string, stderr: string, profile?: string): CliAuth {
  if (kind === 'claude') {
    try {
      const result = JSON.parse(plain(stdout))
      if (profile && result?.configDirectory != null &&
          (typeof result.configDirectory !== 'string' || !isAbsolute(result.configDirectory) || resolve(result.configDirectory) !== resolve(profile))) {
        return unknown('응답한 Claude 프로필이 연결 설정과 다릅니다.')
      }
      if (code === 0 && result?.loggedIn === true && result.authMethod !== 'none') {
        if (result.loginExpiresAt != null && !(Date.parse(result.loginExpiresAt) > Date.now())) return unknown()
        return authenticated()
      }
      if (code === 1 && result?.loggedIn === false) return login()
    } catch { /* 이전 CLI는 JSON 대신 도움말이나 오류를 표시할 수 있다. */ }
    return unknown()
  }
  // Codex는 정상 상태도 stderr에 쓴다. 코드 1은 설정 오류일 수도 있다.
  const output = plain(stdout + '\n' + stderr)
  if (/^Error checking login status\b/im.test(output)) return unknown()
  const signedIn = /^(?:Logged in using (?:ChatGPT|(?:personal )?access token|Amazon Bedrock (?:API key|AWS access keys))|(?:Logged in using an API key|API key configured)(?: - .+)?)$/im.test(output)
  const signedOut = /^Not logged in\.?$/im.test(output)
  if (code === 0 && signedIn && !signedOut) return authenticated()
  if (code === 1 && signedOut && !signedIn) return login()
  return unknown()
}

function profilePath({ kind, env }: AuthTarget) {
  const home = env.HOME || homedir()
  return kind === 'codex' ? env.CODEX_HOME || join(home, '.codex') : env.CLAUDE_CONFIG_DIR || join(home, '.claude')
}

// 명시적 확인 때만 전용 홈을 준비한다. 처음 생성되는 공유 링크도 확인 전 기준에 포함한다.
export function prepareAuth(target?: AuthTarget) {
  if (!target || !isAbsolute(target.file) || basename(target.file) !== target.kind) return null
  const home = profilePath(target)
  if (!isAbsolute(home)) return null
  try {
    return target.kind === 'codex' ? codexHome(target.dataDir, target.env) : { home, env: target.env }
  } catch { return null }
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
  return [kind, homes, stamps]
}

// 명시적인 연결 확인에서만 호출한다. 셸이나 실행기, 사용자 등록 인자로 상태 명령을 구성하지 않는다.
export async function checkAuth(target?: AuthTarget, profile = prepareAuth(target)): Promise<CliAuth> {
  if (!target) return unknown('이 실행 설정에서는 인증 상태를 별도로 확인할 수 없습니다.')
  if (!profile) return unknown('이 CLI의 인증 설정이나 실행 경로를 확인할 수 없습니다.')
  const { kind, file } = target
  try {
    const actual = await realpath(file)
    if (/\/(?:npx|npx-cli\.js|uvx|uv|codex-acp|claude-code-acp)(?:\/|$)/.test(actual)) return unknown()
    if ((await stat(actual)).mode & 0o002) return unknown()
    const args = kind === 'codex' ? ['login', 'status'] : ['auth', 'status']
    const cwd = await mkdtemp(join(tmpdir(), 'wwg-auth-'))
    try {
      return await new Promise<CliAuth>(resolve => {
        const child = execFile(file, args, {
          cwd, env: profile.env, shell: false, encoding: 'utf8', timeout: 5_000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024,
        }, (error, stdout, stderr) => {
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
