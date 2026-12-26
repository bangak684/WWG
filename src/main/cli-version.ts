import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { catalogMatch } from '../shared/agent-catalog'
import type { CliInstallation } from '../shared/cli'
import { AGENT_PRESETS, type AgentDef } from './agents'
import type { ScanRoots } from './cli-inventory'

type Version = Pick<CliInstallation, 'version' | 'versionSource' | 'versionIssue'>
type Binary = { path: string; actual: string; fingerprint: string }
const probes = new WeakMap<AgentDef, { fingerprint: string; result: Promise<Version | undefined> }>()
const prefixes: Record<string, RegExp> = {
  agy: /^(?:agy|antigravity(?: cli)?)\s+/i,
  opencode: /^opencode\s+/i,
  codex: /^codex(?:-cli)?\s+/i,
  claude: /^claude(?: code)?\s+/i,
  copilot: /^(?:github )?copilot(?: cli)?\s+/i,
  omp: /^(?:omp|oh my pi)\s+/i,
}

// 의존성 경고나 업데이트 안내에 나온 숫자는 버전으로 쓰지 않는다. 출력 원문은 반환하지 않는다.
function parseVersion(name: string, output: string) {
  const versions = new Set<string>()
  const lines = output.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').split(/[\r\n]/).map(s => s.trim()).filter(Boolean)
  for (const line of lines) {
    if (/^(?:error|fatal|usage)\b/i.test(line)) return
    let value = line.replace(prefixes[name], '')
    if (name === 'claude') value = value.replace(/\s+\(Claude Code\)$/i, '')
    if (lines.length > 1 && value === line) continue
    const version = /^v?(\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?)$/.exec(value)?.[1]
    if (version && version.length <= 71) versions.add(version)
  }
  if (versions.size === 1) return [...versions][0]
}

// Mac의 독립 설치 바이너리만 허용한다. 같은 이름의 셸 래퍼에는 --version도 전달하지 않는다.
async function nativeExecutable(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || (stat.mode & 0o002)) return false
    const magic = Buffer.alloc(4)
    await file.read(magic, 0, magic.length, 0)
    return ['cffaedfe', 'cafebabe', 'cafebabf'].includes(magic.toString('hex'))
  } finally { await file.close() }
}

// 프리셋, 고정 인자와 기본 설치 위치가 모두 일치할 때만 사용한다. Muse 등 다운로드 가능한 런처는 제외한다.
export async function directVersion(def: AgentDef, { path, actual, fingerprint }: Binary, roots: ScanRoots, bridge: boolean,
  unchanged: () => Promise<boolean>): Promise<Version | undefined> {
  // agents.json에서 같은 id와 인자를 복제해도 원본 프리셋만 실행할 수 있다.
  if (!AGENT_PRESETS.includes(def)) return
  const name = basename(path)
  const spec = catalogMatch(def)
  if (!Object.hasOwn(prefixes, name)) return
  if (bridge ? name !== 'codex' : !spec?.preset || spec.id !== def.id || spec.command !== name) return
  const dirs = [...roots.prefixes.map(p => join(p, 'bin')), join(roots.home, '.local/bin')]
  if (name === 'opencode') dirs.push(join(roots.home, '.opencode/bin'))
  if (!dirs.includes(dirname(path)) || !dirs.includes(dirname(actual)) || basename(actual) !== name) return

  // 진행 중인 조회를 공유하고 같은 바이너리의 성공 결과만 재사용한다.
  const previous = probes.get(def)
  if (previous?.fingerprint === fingerprint) return previous.result
  const result = probeVersion(actual, name, unchanged)
  probes.set(def, { fingerprint, result })
  const version = await result
  if (!version?.version && probes.get(def)?.result === result) probes.delete(def)
  return version
}

async function probeVersion(path: string, name: string, unchanged: () => Promise<boolean>): Promise<Version | undefined> {
  try {
    if (!await nativeExecutable(path)) return
    if (!await unchanged()) return { versionIssue: '버전 확인 전에 실행 파일이 바뀌었습니다.' }
    return await new Promise<Version>(resolve => {
      const child = execFile(path, ['--version'], {
        cwd: '/', shell: false, encoding: 'utf8', timeout: 2_000, killSignal: 'SIGKILL', maxBuffer: 16 * 1024,
        env: {
          PATH: '/usr/bin:/bin', CI: '1', NO_COLOR: '1', NO_UPDATE_NOTIFIER: '1',
          DISABLE_AUTOUPDATER: '1', OPENCODE_DISABLE_AUTOUPDATE: '1',
        },
      }, (error, stdout, stderr) => {
        if (error) return resolve({ versionIssue: error.killed ? '버전 확인 시간이 초과되었습니다.' : '버전 확인 명령이 실패했습니다.' })
        const version = parseVersion(name, stdout + '\n' + stderr)
        resolve(version ? { version, versionSource: 'cli' } : { versionIssue: '응답에서 실행 파일의 버전을 확인할 수 없습니다.' })
      })
      child.stdin?.end()
    })
  } catch {
    return { versionIssue: '버전 확인을 위해 실행 파일을 열 수 없습니다.' }
  }
}
