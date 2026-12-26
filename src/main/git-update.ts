import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdtemp, readFile, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { updateVersion } from '../shared/update-version'

const origin = 'https://github.com/bangak684/WWG.git'
const ref = 'refs/heads/stable'
const sha = /^[a-f0-9]{40}$/
const git = '/usr/bin/git'

export class GitUpdateError extends Error {}
export type GitBuild = { base: string; source: boolean }
export type LocalZip = { path: string; version: string; size: number; sha256: string; dispose: () => Promise<void> }
export type GitUpdates = {
  installed?: string
  check: () => Promise<string | null>
  prepare: (commit: string, progress: (message: string) => void, signal: AbortSignal) => Promise<LocalZip | null>
}

// 빌드에는 로그인 셸의 실행 경로만 필요하다. 하네스 키, Node 옵션, Git URL 재작성 설정은 전달하지 않는다.
function buildEnv(path: string) {
  return {
    PATH: [...path.split(':').filter(isAbsolute), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
    HOME: homedir(), TMPDIR: tmpdir(), LANG: 'en_US.UTF-8',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: 'https', npm_config_userconfig: '/dev/null',
  }
}

// npm이 띄운 하위 빌드 프로세스까지 같이 중단한다. 외부 명령의 출력을 UI로 보내지 않는다.
function run(file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal, issue: string) {
  return new Promise<string>((resolve, reject) => {
    signal.throwIfAborted()
    const child = spawn(file, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
    let result = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { if (result.length < 1024) result += chunk })
    const stop = () => {
      if (child.pid) try { process.kill(-child.pid, 'SIGKILL') } catch { /* 이미 종료됨 */ }
    }
    signal.addEventListener('abort', stop, { once: true })
    child.once('error', () => reject(new GitUpdateError(issue)))
    child.once('close', code => {
      signal.removeEventListener('abort', stop)
      if (code === 0 && !signal.aborted) resolve(result.trim())
      else reject(new GitUpdateError(issue))
    })
  })
}

export function parseStableRef(result: string, base: string) {
  const [commit, branch, extra] = result.split('\t')
  if (!sha.test(commit) || branch !== ref || extra !== undefined) throw new GitUpdateError('GitHub stable 커밋을 확인할 수 없습니다.')
  return commit === base ? null : commit
}

export function sourceVersion(manifest: unknown) {
  if (!manifest || typeof manifest !== 'object' || !('name' in manifest) || manifest.name !== 'wwg' ||
      !('wwgGitUpdate' in manifest) || manifest.wwgGitUpdate !== 1 ||
      !('version' in manifest) || !updateVersion(manifest.version)) {
    throw new GitUpdateError('이 커밋은 WWG Git 업데이트를 지원하지 않습니다. stable에 지원 코드가 포함됐는지 확인하세요.')
  }
  return manifest.version as string
}

export function gitUpdates(build: GitBuild, path: string, confirm: (commit: string) => Promise<boolean>): GitUpdates {
  const env = buildEnv(path)
  return {
    installed: build.source ? build.base : undefined,
    async check() {
      const result = await run(git, ['ls-remote', '--exit-code', origin, ref], tmpdir(), env, AbortSignal.timeout(20_000),
        'GitHub stable 조회에 실패했습니다. 이 Mac의 Git 설치와 네트워크를 확인하세요.')
      return parseStableRef(result, build.base)
    },
    async prepare(commit, progress, signal) {
      if (!sha.test(commit) || commit === build.base) throw new GitUpdateError('업데이트할 커밋을 다시 확인하세요.')
      const fingerprint = (await readFile(join(homedir(), 'Library/Application Support/WWG/local-signing.sha1'), 'utf8').catch(() => '')).trim()
      if (!/^[0-9a-f]{40}$/i.test(fingerprint)) throw new GitUpdateError('Git 업데이트에는 이 Mac의 WWG 로컬 서명 인증서가 필요합니다.')
      if (!await confirm(commit)) return null
      signal.throwIfAborted()
      const dir = await mkdtemp(join(tmpdir(), 'wwg-git-'))
      const dispose = () => rm(dir, { recursive: true, force: true, maxRetries: 2 }).catch(() => {})
      const repo = join(dir, 'source')
      const step = (file: string, args: string[], issue: string, cwd = repo) =>
        run(file, args, cwd, { ...env, TMPDIR: dir, WWG_SOURCE_REVISION: commit },
          AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)]), issue)
      try {
        progress('stable 소스와 커밋 이력을 확인하고 있습니다…')
        await step(git, ['clone', '--single-branch', '--no-tags', '--no-checkout', '--branch', 'stable', origin, repo],
          'WWG 소스를 받지 못했습니다. 네트워크를 확인하세요.', dir)
        const changed = '확인 후 stable이 변경됐습니다. 업데이트를 다시 확인하세요.'
        if (await step(git, ['rev-parse', 'HEAD'], changed) !== commit) throw new GitUpdateError(changed)
        if (build.base) await step(git, ['merge-base', '--is-ancestor', build.base, commit],
          '현재 앱에서 이어지는 커밋이 아닙니다. stable 이력을 확인하세요.')
        await step(git, ['checkout', '--detach', commit], '선택한 커밋을 열지 못했습니다.')
        const version = sourceVersion(JSON.parse(await readFile(join(repo, 'package.json'), 'utf8')))
        progress('잠금 파일에 맞춰 빌드 도구와 의존성을 준비하고 있습니다…')
        await step('npm', ['ci', '--prefer-offline', '--no-audit', '--no-fund'],
          '의존성 설치에 실패했습니다. Node.js, npm, 네트워크와 package-lock.json을 확인하세요.')
        progress('이 Mac에서 WWG를 빌드하고 서명을 검사하고 있습니다…')
        // release:zip은 로컬 빌드·서명·압축 해제 검증만 수행한다. GitHub 게시 명령은 실행하지 않는다.
        await step('npm', ['run', 'release:zip'], '로컬 빌드 또는 서명에 실패했습니다. Node.js와 WWG 서명 인증서를 확인하세요.')
        signal.throwIfAborted()
        progress('설치 파일의 크기와 SHA-256을 확인하고 있습니다…')
        const name = 'WWG-' + version + '-mac-arm64.zip'
        const file = join(repo, 'release', name)
        const stat = await lstat(file)
        if (!stat.isFile() || !stat.size) throw new GitUpdateError('빌드된 WWG ZIP이 올바르지 않습니다.')
        const hash = createHash('sha256')
        for await (const chunk of createReadStream(file, { signal })) hash.update(chunk)
        const digest = hash.digest('hex')
        if ((await readFile(file + '.sha256', 'utf8')).trim() !== digest + '  ' + name) {
          throw new GitUpdateError('로컬 ZIP 체크섬이 일치하지 않습니다.')
        }
        return { path: file, version, size: stat.size, sha256: digest, dispose }
      } catch (error) {
        await dispose()
        throw error
      }
    },
  }
}
