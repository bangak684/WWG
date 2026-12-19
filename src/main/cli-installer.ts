import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { commandText } from '../shared/agents'
import type { Installer } from './cli-inventory'

export type InstallCommand = { file: string; args: string[]; museInstall?: boolean }
export type InstallerRun = (cmd: InstallCommand) => Promise<string>
export class UpdateError extends Error {}

// 0.3.0-rc.2와 같은 사전 배포를 쓰는 경우도 있다. 새 버전이 없으면 재설치하지 않는다.
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([A-Za-z0-9.-]+))?(?:\+[A-Za-z0-9.-]+)?$/
export function compareVersion(a: string, b: string) {
  const left = versionPattern.exec(a)
  const right = versionPattern.exec(b)
  if (!left || !right) throw new UpdateError('버전 정보를 비교할 수 없어 설치를 건너뛰었습니다.')
  for (const i of [1,2,3]) if (left[i] !== right[i]) return Number(left[i]) - Number(right[i])
  const l = left[4]?.split('.'), r = right[4]?.split('.')
  if (!l || !r) return !l && !r ? 0 : !l ? 1 : -1
  for (let i = 0; i < Math.min(l.length,r.length); i++) {
    if (l[i] === r[i]) continue
    const nl = /^\d+$/.test(l[i]), nr = /^\d+$/.test(r[i])
    if (nl && nr) return Number(l[i])-Number(r[i])
    if (nl !== nr) return nl ? -1 : 1
    return l[i] < r[i] ? -1 : 1
  }
  return l.length-r.length
}

const plain = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r/g,'\n')

export const runInstaller: InstallerRun = async ({file, args, museInstall}) => {
  const cwd = await mkdtemp(join(tmpdir(), 'wwg-upgrade-'))
  try {
    const env: NodeJS.ProcessEnv = {
      PATH: [...new Set([dirname(file), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'])].join(delimiter),
      CI: '1', NO_COLOR: '1', HOMEBREW_NO_ENV_HINTS: '1', HOMEBREW_NO_AUTOREMOVE: '1', HOMEBREW_NO_INSTALL_CLEANUP: '1',
      HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK: '1', GIT_TERMINAL_PROMPT: '0',
      ...(museInstall && { MUSE_LAUNCHER_INSTALL: '1' }),
    }
    for (const k of ['HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR']) if (process.env[k]) env[k] = process.env[k]
    const probe = args.includes('--help') || args.includes('--version')
    const timeout = probe ? 15_000 : args[0] === 'view' ? 45_000 : 300_000
    return await new Promise<string>((resolve,reject) => {
      const child = execFile(file, args, { cwd, env, shell: false, encoding: 'utf8', timeout, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
        // agy는 도움말을 stderr에 쓴다. npm의 JSON에는 경고를 섞지 않는다.
        const output = plain(stdout + '\n' + stderr)
        if (!err && (probe || !/^\s*(?:error:|update failed\b|failed to (?:check for updates|update|upgrade)\b)/im.test(output))) {
          resolve(args[0] === 'view' ? stdout : output)
          return
        }
        // 원문에는 토큰, 레지스트리 주소, 환경 정보 등이 섞일 수 있다.
        const message = err?.killed ? '응답 시간이 초과됐습니다. 설치 상태를 다시 확인해 주세요.'
          : err?.code === 'ENOENT' ? '설치 도구를 찾지 못했습니다. 실행 경로를 확인하세요.'
          : err?.code === 'EACCES' || /EACCES|EPERM|permission denied|not writable/i.test(output) ? '설치 경로에 쓸 권한이 없습니다. 터미널에서 설치 권한을 확인하세요.'
          : /ENOTFOUND|EAI_AGAIN|ETIMEDOUT|could not resolve|failed to connect|network error|connection refused|could not reach/i.test(output) ? '네트워크에 연결할 수 없습니다. 연결 후 다시 시도하세요.'
          : /unauthorized|authentication (?:failed|required)|not logged in|login required|please log in/i.test(output) ? '인증이 필요합니다. 터미널에서 로그인 후 다시 시도하세요.'
          : /required by|depends on/i.test(output) ? '다른 프로그램이 이 패키지를 사용하고 있습니다.'
          : /unknown (?:command|option)|unrecognized arguments|not a valid subcommand/i.test(output) ? '설치된 버전에서 이 명령이나 옵션을 지원하지 않습니다.'
          : '설치 도구가 작업을 완료하지 못했습니다.' + (typeof err?.code === 'number' ? ' 종료 코드 ' + err.code : '')
        reject(new UpdateError(message))
      })
      child.stdin?.end()
    })
  } finally { await rm(cwd, { recursive: true, force: true }).catch(() => {}) }
}

// 화면에 표시하는 명령과 실행 인자는 한 곳에서 만든다. npm은 조회한 버전으로 고정한다.
function command(plan: Installer, uninstall: boolean, version = 'latest'): InstallCommand {
  const { kind, file, target, prefix } = plan
  if (kind === 'npm') {
    return { file, args: [uninstall ? 'uninstall' : 'install', '--global', '--prefix', prefix, '--no-fund', '--no-audit',
      uninstall ? target : target + '@' + version] }
  }
  if (kind === 'brew' || kind === 'cask') {
    return { file, args: [uninstall ? 'uninstall' : 'upgrade', kind === 'brew' ? '--formula' : '--cask', target] }
  }
  if (uninstall) throw new UpdateError('이 설치 방식은 자동 제거를 지원하지 않습니다.')
  switch (kind) {
    case 'muse': return { file, args: [], museInstall: true }
    case 'hermes': return { file, args: ['update','--yes','--no-gateway-restart','--backup'] }
    case 'opencode': return { file, args: ['upgrade','--method','curl'] }
    case 'claude':
    case 'codex':
    case 'agy': return { file, args: ['update'] }
  }
}

export function updateCommandText(plan: Installer) {
  const cmd = command(plan, false)
  return (cmd.museInstall ? 'MUSE_LAUNCHER_INSTALL=1 ' : '') + commandText({command: cmd.file, args: cmd.args})
}

// 목록 탐색 시에는 실행하지 않는다. 승인한 독립 설치본 중 메타데이터가 없는 도구에 한정한다.
export async function installedVersion(plan: Installer, version: string | undefined, run: InstallerRun) {
  if (version) return version
  if (plan.kind === 'agy' || plan.kind === 'opencode' || plan.kind === 'hermes') {
    const out = plain(await run({ file: plan.file, args: ['--version'] }))
    if (plan.kind === 'hermes') {
      const line = out.split('\n').find(s => /^\s*Hermes(?: Agent)?\s+v?\d/i.test(s))
      const release = line?.match(/v?(\d+\.\d+\.\d+(?:-[\w.-]+)?)/)?.[1]
      const commit = line?.match(/\bupstream\s+([a-f\d]{7,40})\b/i)?.[1]
      if (release) return release + (commit ? '+' + commit : '')
    } else {
      const release = out.match(/^\s*(?:(?:agy|opencode)\s+)?v?(\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?)\s*$/im)?.[1]
      if (release) return release
    }
  }
  throw new UpdateError('실행 파일의 버전을 확인할 수 없습니다. 설치 위치와 상태를 확인하세요.')
}

async function verifyCommand(plan: Installer, args: string[], run: InstallerRun, recheck: () => Promise<void>) {
  const { file, kind } = plan
  const help = plain(await run({ file, args: ['--help'] }))
  // Claude의 update|upgrade, OpenCode의 upgrade, update와 구버전의 opencode upgrade [version].
  const supported = help.split('\n').some(line => {
    const entry = kind === 'opencode' ? line.trimStart().replace(/^opencode\s+/, '') : line.trimStart()
    const names = entry.match(/^((?:update|upgrade)(?:[|,]\s*(?:update|upgrade))?)(?=\s{2,}|\s+[\[<]|$)/)?.[1]
    return names?.split(/[|,]\s*/).includes(args[0])
  })
  if (!supported) throw new UpdateError('설치된 버전의 도움말에서 ' + args[0] + ' 명령을 확인할 수 없습니다.')
  if (kind === 'hermes' || kind === 'opencode') {
    await recheck()
    const detail = plain(await run({ file, args: [args[0],'--help'] }))
    const options: string[] = detail.match(/--[a-z][a-z-]*/g) ?? []
    if (kind === 'opencode') {
      if (!options.includes('--method') || !/\bcurl\b/.test(detail)) throw new UpdateError('이 OpenCode에서는 독립 설치본의 업데이트 방식을 지정할 수 없습니다.')
      return
    }
    const missing = args.slice(1).filter(flag => !options.includes(flag))
    if (missing.length) throw new UpdateError('이 Hermes에는 ' + missing.join(', ') + ' 옵션이 없습니다. 터미널에서 hermes update를 실행하세요.')
  }
}

// Homebrew의 패키지 리비전과 Muse의 빌드 번호도 숫자로 비교한다.
export function verifyVersions(before: string, after: string, expected?: string) {
  if (expected && after !== expected) throw new UpdateError('npm이 요청한 ' + expected + ' 버전이 설치되지 않았습니다. 확인된 버전은 ' + after + '입니다.')
  if (before === after) return 'current'
  const split = (s: string) => {
    const [, release, rev] = /^(.*?)(?:_(\d+))?$/.exec(s)!
    return { version: release.replace(/-R(\d+)/, '-R.$1'), revision: Number(rev ?? 0) }
  }
  const a = split(before), b = split(after)
  if (!versionPattern.test(a.version) || !versionPattern.test(b.version)) {
    throw new UpdateError('업데이트 전후 버전을 비교할 수 없습니다. ' + before + ' → ' + after)
  }
  const diff = compareVersion(b.version, a.version) || b.revision - a.revision
  if (diff < 0) throw new UpdateError('설치 버전이 낮아졌습니다. ' + before + ' → ' + after)
  return 'updated'
}

type Outcome = { state: 'current' } | { state: 'removed' } | { state: 'done'; before: string; expected?: string }
export async function install(plan: Installer, uninstall: boolean, current: string | undefined,
  run: InstallerRun, recheck: () => Promise<void>, phase: (text: string) => void = () => {}): Promise<Outcome> {
  const { kind, file, target } = plan
  if (uninstall) {
    await run(command(plan, true))
    return { state: 'removed' }
  }
  let expected: string | undefined
  if (kind === 'npm') {
    phase('최신 버전 조회 중')
    const response = await run({ file, args: ['view', target + '@latest', 'version', '--json'] })
    let latest: unknown
    try { latest = JSON.parse(response) } catch { /* 잘못된 응답은 화면에 노출하지 않는다. */ }
    if (!current || typeof latest !== 'string' || latest.length > 80) throw new UpdateError('npm에서 최신 버전을 확인하지 못했습니다.')
    const diff = compareVersion(latest, current)
    await recheck()
    if (diff <= 0) return { state: 'current' }
    expected = latest
  } else if (kind !== 'brew' && kind !== 'cask' && kind !== 'muse') {
    phase('업데이트 명령 확인 중')
    await verifyCommand(plan, command(plan, false).args, run, recheck)
    await recheck()
  }
  phase('설치 버전 확인 중')
  const before = await installedVersion(plan, current, run)
  if (!current) await recheck()
  phase('업데이트 실행 중')
  await run(command(plan, false, expected))
  return { state: 'done', before, expected }
}
