import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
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
    return await new Promise<string>((resolve,reject) => {
      const child = execFile(file, args, { cwd, env, shell: false, encoding: 'utf8', timeout: 180_000, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (!err) { resolve(stdout); return }
        // 원문에는 토큰, 레지스트리 주소, 환경 정보 등이 섞일 수 있다.
        const message = err.killed ? '시간이 너무 오래 걸립니다. 설치 상태를 다시 확인해 주세요.'
          : /EACCES|EPERM|permission denied|not writable/i.test(stderr) ? '설치 경로에 쓸 권한이 없습니다. 터미널에서 설치 권한을 확인하세요.'
          : /ENOTFOUND|EAI_AGAIN|ETIMEDOUT|could not resolve|failed to connect/i.test(stderr) ? '네트워크에 연결할 수 없습니다. 연결 후 다시 시도하세요.'
          : /required by|depends on/i.test(stderr) ? '다른 프로그램이 이 패키지를 사용하고 있습니다.'
          : '설치 도구가 작업을 완료하지 못했습니다. 터미널에서 설치 상태를 확인하세요.'
        reject(new UpdateError(message))
      })
      child.stdin?.end()
    })
  } finally { await rm(cwd, { recursive: true, force: true }).catch(() => {}) }
}

export async function install(plan: Installer, uninstall: boolean, current: string | undefined,
  run: InstallerRun, recheck: () => Promise<void>): Promise<'current' | 'done'> {
  const { kind, file, prefix, target } = plan
  if (kind === 'npm') {
    const options = ['--global', '--prefix', prefix, '--no-fund', '--no-audit']
    if (uninstall) {
      await run({ file, args: ['uninstall', ...options, target] })
    } else {
      const latest = JSON.parse(await run({ file, args: ['view', target + '@latest', 'version', '--json'] }))
      if (!current || typeof latest !== 'string' || latest.length > 80) throw new UpdateError('최신 버전을 확인하지 못했습니다.')
      if (compareVersion(latest, current) <= 0) return 'current'
      await recheck()
      await run({ file, args: ['install', ...options, target + '@' + latest] })
    }
  } else if (kind === 'brew') {
    await run({ file, args: [uninstall ? 'uninstall' : 'upgrade', '--formula', target] })
  } else if (uninstall) {
    throw new UpdateError('이 설치 방식은 자동 제거를 지원하지 않습니다.')
  } else if (kind === 'muse') {
    await run({ file, args: [], museInstall: true })
  } else {
    // 오래된 독립 설치본은 update 명령을 질문으로 받을 수 있으므로 먼저 명령 목록을 확인한다.
    if (kind !== 'hermes') {
      const help = await run({ file, args: ['--help'] })
      if (!/^\s*update(?:\s|$)/mi.test(help.replace(/\x1b\[[0-9;]*m/g,''))) throw new UpdateError('설치된 버전에서 update 명령을 확인할 수 없습니다.')
      await recheck()
    }
    await run({ file, args: kind === 'hermes' ? ['update','--no-gateway-restart','--backup'] : ['update'] })
  }
  return 'done'
}
