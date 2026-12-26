import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path'
import { agentCatalog, catalogMatch } from '../shared/agent-catalog'
import type { CliCandidate, CliInstallation, ProviderCandidate } from '../shared/cli'
import type { AgentDef } from './agents'
import { updateCommandText } from './cli-installer'
import { directVersion } from './cli-version'

export type ScanRoots = { home: string; prefixes: string[] }
export const defaultRoots = (): ScanRoots => ({ home: homedir(), prefixes: ['/opt/homebrew', '/usr/local'] })
export type Installer = { kind: 'npm' | 'brew' | 'cask' | 'claude' | 'codex' | 'agy' | 'hermes' | 'muse' | 'opencode'; file: string; target: string; prefix: string; fingerprint: string }
export type Examined = { info: CliInstallation; installer?: Installer; actual?: string }
type Executable = {
  path: string; actual: string; fingerprint: string
  // null은 Muse 런처를 확인했지만 런처가 선택한 본체가 없는 경우다.
  muse?: { version: string; binary: Executable } | null
}
const catalog: [string, string, ...string[]][] = [
  ...agentCatalog.filter(p => !p.preset).map((p): [string,string,...string[]] => [p.command, p.name, ...p.args]),
  ['codex-acp', 'Codex ACP'], ['hermes-acp', 'Hermes ACP'],
]
const npmOwners: Record<string,string[]> = {
  claude: ['@anthropic-ai/claude-code'],
  codex: ['@openai/codex'], dsh: ['@deepseek-ai/dsh'], opencode: ['opencode-ai', '@opencode/cli'],
  gemini: ['@google/gemini-cli'], copilot: ['@github/copilot'], 'pi-acp': ['pi-acp'], omp: ['@oh-my-pi/pi-coding-agent'],
  'codex-acp': ['@agentclientprotocol/codex-acp', '@zed-industries/codex-acp'],
}
const formulas: Record<string,string[]> = {
  dsh: ['dsh'], opencode: ['opencode', 'opencode-v2'], omp: ['omp'], gemini: ['gemini-cli'],
  copilot: ['copilot', 'copilot-cli'], goose: ['goose'], kimi: ['kimi-cli'], 'kiro-cli': ['kiro-cli'],
  'codex-acp': ['codex-acp'], hermes: ['hermes-agent'], codex: ['codex'],
}
const casks: Record<string,string[]> = { claude: ['claude-code', 'claude-code@latest'], codex: ['codex'], copilot: ['copilot-cli'] }
const taps: Record<string,string> = { 'opencode-v2': 'anomalyco/tap', opencode: 'anomalyco/tap', omp: 'can1357/tap' }
const safeName = (s: string) => /^[a-zA-Z0-9][a-zA-Z0-9+_.-]{0,79}$/.test(s)
const safePath = (s: string) => isAbsolute(s) && !/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(s)

async function executable(path: string): Promise<Executable | undefined> {
  if (!safePath(path)) return
  try {
    const actual = await realpath(path)
    if (!safePath(actual)) return
    const st = await stat(actual)
    if (!st.isFile()) return
    await access(path, constants.X_OK)
    return { path, actual, fingerprint: [actual, st.dev, st.ino, st.mtimeMs, st.ctimeMs, st.size].join(':') }
  } catch { return }
}

async function smallFile(path: string) {
  try {
    const st = await stat(path)
    if (st.isFile() && st.size <= 256 * 1024) return await readFile(path, 'utf8')
  } catch { /* 권한이 없거나 읽는 동안 바뀐 파일은 자동 관리하지 않는다. */ }
  return ''
}
async function metadata(path: string) {
  try { return JSON.parse(await smallFile(path)) } catch { return null }
}
const cleanVersion = (s: unknown): s is string => typeof s === 'string' && s.length <= 71 &&
  /^\d+(?:\.\d+)+(?:-[\w.-]+)?(?:\+[\w.-]+)?(?:_\d+)?$/.test(s)
const beneath = (file: string, root: string) => file.startsWith(root + sep)
const unique = <T>(list: T[]) => [...new Set(list)]
const bin = (prefix: string) => join(prefix, 'bin')

function runnerOf(file: Executable): CliInstallation['runner'] {
  for (const path of [file.path, file.actual]) {
    const name = basename(path)
    if (name === 'npx' || name === 'npx-cli.js') return 'npx'
    if (name === 'uvx') return 'uvx'
  }
}

// codex 링크와 CODEX_PATH가 어댑터의 실행 파일 또는 패키지 내부를 가리킬 수 있다.
function codexAdapter(file: Executable) {
  return [file.path, file.actual].some(path => /\/codex-acp(?:\.[cm]?js)?(?:\/|$)/.test(path))
}
function missingBody(id: string, file: Executable) {
  return file.muse === null || (id === 'codex' && codexAdapter(file))
}

// 버전의 근거와 업데이트 권한을 분리한다. 다른 prefix에서 연결한 링크도 실제 진입점만 확인한다.
async function npmPackage(name: string, actual: string) {
  const marker = '/node_modules/'
  const start = actual.lastIndexOf(marker)
  if (start < 0) return
  const root = actual.slice(0, start + marker.length)
  const owner = /^((?:@[\w.-]+\/)?[\w.-]+)\//.exec(actual.slice(root.length))?.[1]
  const known = Object.hasOwn(npmOwners, name)
  if (!owner || (known && !npmOwners[name].includes(owner))) return
  const folder = join(root, owner)
  const meta = await metadata(join(folder, 'package.json'))
  const version: unknown = meta?.version
  if (meta?.name !== owner || !cleanVersion(version)) return
  const entry = typeof meta.bin === 'string' && (known || basename(owner) === name) ? meta.bin : meta.bin?.[name]
  if (typeof entry !== 'string') return
  const declared = resolve(folder, entry)
  if (!beneath(declared, folder) || (declared !== actual && await realpath(declared).catch(() => '') !== actual)) return
  // 패키지 내부에 별도 링크가 있거나 관리 허용 목록 밖이면 버전 표시만 한다.
  return { folder, owner, version, manageable: known && declared === actual }
}

export function cliDirectories(path: string, roots: ScanRoots = defaultRoots()) {
  const dirs = unique(path.split(delimiter).filter(safePath).map(normalize))
  const searchDirs = unique([...dirs, ...roots.prefixes.map(bin),
    ...['.local','.npm-global','.bun','.opencode'].map(dir => bin(join(roots.home, dir)))])
  return { dirs, searchDirs }
}

export class CliScanner {
  private readonly dirs: string[]
  private readonly searchDirs: string[]
  private readonly codexCommand: string
  private readonly pending = new Map<string, Promise<Executable | undefined>>()
  constructor(path: string, private readonly roots: ScanRoots = defaultRoots(), codexPath?: string) {
    const { dirs, searchDirs } = cliDirectories(path, roots)
    this.codexCommand = codexPath || 'codex'
    this.dirs = dirs
    this.searchDirs = searchDirs
  }
  private find(command: string, extra = false) {
    // 동시에 진행 중인 탐색만 공유한다. 다음 조회에서는 링크 교체와 새 설치를 다시 확인한다.
    const key = (extra ? '+' : '-') + command
    const current = this.pending.get(key)
    if (current) return current
    const lookup = this.lookup(command, extra).finally(() => this.pending.delete(key))
    this.pending.set(key, lookup)
    return lookup
  }
  private async resolveFile(path: string) {
    const file = await executable(path)
    if (!file || path !== file.actual || path !== join(this.roots.home, '.local/bin/muse')) return file
    const body = await smallFile(path)
    if (body.includes('MUSE_LAUNCHER_INSTALL:-0') && body.includes('update_binary "$dir"') && body.includes('muse-stable')) {
      const version = (await smallFile(join(dirname(path), '.muse-version'))).trim()
      const binary = cleanVersion(version) && await executable(join(dirname(path), 'muse-bin-' + version))
      file.muse = binary ? { version, binary } : null
    }
    return file
  }
  private async lookup(command: string, extra: boolean) {
    if (isAbsolute(command)) return this.resolveFile(command)
    if (!command || command.includes('/')) return
    for (const dir of (extra || command === 'claude' ? this.searchDirs : this.dirs)) {
      const found = await this.resolveFile(join(dir, command))
      if (found) return found
    }
  }

  async alternative(def: AgentDef) {
    if (isAbsolute(def.command) || await this.find(def.command)) return
    const file = await this.find(def.command,true)
    return file && !missingBody(def.id, file) && file.path.length <= 200 ? file : undefined
  }

  // WWG의 Codex 프리셋은 별도 버전의 ACP 어댑터를 쓴다. npx 자체를 관리 대상으로 삼지 않는다.
  private bridge(def: AgentDef) {
    return def.id === 'codex' && basename(def.command) === 'npx' && def.args.length === 2 && def.args[0] === '-y' &&
      /^@(?:agentclientprotocol|zed-industries)\/codex-acp@\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(def.args[1])
  }

  // 실제 실행 파일이 바뀌었으면 예전 연결 결과를 표시하지 않는다. 런처와 본체를 따로 추적한다.
  async connectionKey(def: AgentDef, info?: CliInstallation) {
    const launch = await this.find(def.command)
    if (!launch || launch.muse === null) return
    const installation = info ?? (await this.inspect(def)).info
    if (installation.installation === 'missing') return
    const target = this.bridge(def) ? await this.find(this.codexCommand) : launch.muse?.binary ?? launch
    // 일시적인 --version 실패와 재시도는 설치본 변경이 아니다. 패키지나 경로의 버전 변경은 반영한다.
    const version = installation.versionSource === 'package' || installation.versionSource === 'path' ? installation.version : undefined
    // 인자에는 사용자 키가 있을 수 있으므로 연결 식별자에 원문을 남기지 않는다.
    return createHash('sha256').update(JSON.stringify([def.command, def.args, launch.path, launch.fingerprint,
      target?.path, target?.fingerprint, installation.installation, version])).digest('hex')
  }

  // 검색·숨김·관리 작업에서는 파일만 확인한다. 표시할 원본 프리셋의 전용 조회만 명시적으로 요청한다.
  async inspect(def: AgentDef, probe = false): Promise<Examined> {
    const bridge = this.bridge(def)
    const launch = await this.find(def.command)
    const base: CliInstallation = { id: def.id, path: null, installation: 'missing', source: '직접 관리', busy: false, update: false, uninstall: false }
    if (!launch) return { info: { ...base, note: bridge ? 'Codex 어댑터에 필요한 npx를 찾지 못했습니다.' : '실행 파일을 찾지 못했습니다.' } }
    const file = bridge ? await this.find(this.codexCommand) : launch
    if (!file || runnerOf(file) || (bridge && missingBody(def.id, file))) {
      const runner = bridge ? 'npx' : runnerOf(launch)
      const note = bridge ? '실행 경로에서 Codex 본체를 찾지 못했습니다. npx 어댑터는 별도로 관리합니다.'
        : runner + ' 공용 실행기로 실행합니다. 실행기는 업데이트하거나 삭제하지 않습니다.'
      return { info: { ...base, installation: 'runner', runner, path: bridge ? null : launch.path, note,
        versionIssue: '실행기만으로는 본체의 설치 버전을 확인할 수 없습니다.' } }
    }
    if (missingBody(def.id, file)) {
      const note = file.muse === null ? 'Muse 런처가 사용할 본체와 버전을 확인할 수 없습니다.'
        : '지정된 경로가 Codex ACP 어댑터를 가리킵니다. Codex 본체를 찾지 못했습니다.'
      return { actual: file.actual, info: { ...base, path: file.muse === null ? file.path : null, note, versionIssue: note } }
    }
    base.path = file.path
    base.installation = 'installed'
    const row = await this.installation(file, base, bridge)
    if (!probe || row.info.version) return row
    const unchanged = async () => {
      if (bridge) {
        const adapter = await this.lookup(def.command, false)
        if (adapter?.path !== launch.path || adapter.fingerprint !== launch.fingerprint) return false
      }
      const current = await this.lookup(bridge ? this.codexCommand : def.command, false)
      return current?.path === file.path && current.fingerprint === file.fingerprint
    }
    const result = await directVersion(def, file, this.roots, bridge, unchanged)
    if (!result) return row
    if (!await unchanged()) {
      const fresh = await this.inspect(def, false)
      if (!fresh.info.version) fresh.info.versionIssue = '확인 중에 실행 파일이 바뀌었습니다. 새로고침하세요.'
      return fresh
    }
    if (result.version) delete row.info.versionIssue
    Object.assign(row.info, result)
    return row
  }

  private async installation(file: Executable, base: CliInstallation, bridge: boolean): Promise<Examined> {
    const unknown = '실행 파일에 해당하는 버전 정보를 확인할 수 없습니다.'
    const manual = (version?: string, versionSource?: CliInstallation['versionSource'],
      note = '설치 출처를 확인할 수 없어 자동 업데이트와 Mac에서 제거를 지원하지 않습니다.'): Examined => ({
      actual: file.actual, info: { ...base, note, ...(version ? { version, versionSource } : { versionIssue: unknown }) },
    })
    const info = (installer: Installer, version?: string): Examined => {
      const { kind, target } = installer
      const source = kind === 'npm' ? 'npm' : kind === 'brew' || kind === 'cask' ? 'Homebrew' : '자체 업데이트'
      const managed = source !== '자체 업데이트'
      const trash = kind === 'codex' ? 'link' : ['agy','hermes','muse'].includes(kind) ? 'file' : undefined
      const versionSource = kind === 'claude' || kind === 'brew' || kind === 'cask' ? 'path' : 'package'
      return { installer, actual: file.actual, info: { ...base, source, ...(version ? { version, versionSource } : { versionIssue: unknown }), package: managed ? target : undefined,
        update: true, updateCommand: updateCommandText(installer), uninstall: managed, trash,
        note: bridge ? 'Codex 본체만 관리합니다. WWG의 ACP 어댑터는 유지됩니다.'
          : kind === 'hermes' ? 'Hermes는 업데이트 전에 백업하고 설정 마이그레이션과 로컬 변경 복구를 자동 승인합니다. 게이트웨이는 재시작하지 않습니다.'
          : kind === 'npm' ? '최신 버전을 먼저 조회한 뒤 새 버전이 있을 때만 해당 버전을 지정해 설치합니다.' : undefined } }
    }
    const name = basename(file.path)
    // CODEX_PATH에 지정된 래퍼를 같은 이름의 다른 관리 대상으로 해석하지 않는다.
    if (bridge && name !== 'codex') return manual()
    const prefix = dirname(dirname(file.path))
    const { home, prefixes } = this.roots
    const binLink = safeName(name) && dirname(file.path) === bin(prefix)
    const brewPrefix = prefixes.find(p => beneath(file.actual, join(p, 'Cellar')) || beneath(file.actual, join(p, 'Caskroom')))
    if (brewPrefix) {
      const cask = beneath(file.actual, join(brewPrefix, 'Caskroom'))
      const brewDir = join(brewPrefix, cask ? 'Caskroom' : 'Cellar')
      const packages = cask ? casks : formulas
      const [pkg, version] = file.actual.slice(brewDir.length + 1).split(sep)
      if (Object.hasOwn(packages, name) && packages[name].includes(pkg) && cleanVersion(version)) {
        const brew = binLink && prefix === brewPrefix && await this.find(join(bin(prefix), 'brew'))
        if (!brew || !beneath(brew.actual, prefix)) return manual(version, 'path')
        let target = pkg
        if (!cask && Object.hasOwn(taps, pkg)) {
          const receipt = await metadata(join(brewDir, pkg, version, 'INSTALL_RECEIPT.json'))
          const tap = receipt?.source?.tap
          if (tap === taps[pkg]) target = taps[pkg] + '/' + pkg
          else if (tap && tap !== 'homebrew/core') {
            return manual(version, 'path', '다른 Homebrew 저장소에서 설치한 패키지입니다. 설치한 저장소에서 직접 관리하세요.')
          }
        }
        return info({ kind: cask ? 'cask' : 'brew', file: brew.path, target, prefix, fingerprint: file.fingerprint + brew.fingerprint }, version)
      }
    }
    const pkg = await npmPackage(name, file.actual)
    if (pkg) {
      const { owner, folder, version } = pkg
      const userPrefixes = [join(home, '.npm-global'), join(home, '.local')]
      const nvm = beneath(prefix, home) && /^\.nvm\/versions\/node\/v[\d.]+$/.test(prefix.slice(home.length + 1))
      if (pkg.manageable && binLink && folder === join(prefix, 'lib/node_modules', owner) &&
          (prefixes.includes(prefix) || userPrefixes.includes(prefix) || nvm)) {
        for (const parent of unique([prefix, ...prefixes])) {
          const npm = await this.find(join(bin(parent), 'npm'))
          if (npm && (npm.actual === join(parent, 'lib/node_modules/npm/bin/npm-cli.js') ||
            beneath(npm.actual, join(parent, 'Cellar')) && npm.actual.endsWith('/npm/bin/npm-cli.js'))) {
            return info({ kind: 'npm', file: npm.path, target: owner, prefix, fingerprint: file.fingerprint + npm.fingerprint + version }, version)
          }
        }
      }
      return manual(version, 'package', '패키지 버전만 확인했습니다. 이 설치본은 설치한 도구에서 직접 관리하세요.')
    }
    const self = (kind: 'claude' | 'codex' | 'agy' | 'muse' | 'hermes' | 'opencode', version?: string, extra = '') =>
      info({ kind, file: file.path, target: name, prefix, fingerprint: file.fingerprint + extra }, version)
    const local = binLink && prefix === join(home, '.local')
    if (name === 'claude' && dirname(file.actual) === join(home, '.local/share/claude/versions') && cleanVersion(basename(file.actual))) {
      const version = basename(file.actual)
      return local ? self('claude', version) : manual(version, 'path')
    }
    if (name === 'codex' && beneath(file.actual, join(home, '.codex/packages/standalone/releases'))) {
      const root = dirname(dirname(file.actual))
      const meta = await metadata(join(root, 'codex-package.json'))
      if (meta?.variant === 'codex' && meta.entrypoint === 'bin/codex' && cleanVersion(meta.version) && file.actual === join(root, 'bin/codex')) {
        const managed = local && (await lstat(file.path).catch(()=>null))?.isSymbolicLink() &&
          (await realpath(dirname(file.path)).catch(()=>'')) === dirname(file.path)
        return managed ? self('codex', meta.version) : manual(meta.version, 'package')
      }
    }
    if (binLink && file.path === file.actual) {
      if (prefix === join(home, '.opencode') && name === 'opencode') return self('opencode')
      if (local) {
        if (name === 'agy') return self('agy')
        if (name === 'hermes' && (await smallFile(file.path)).includes('exec "' + join(home,'.hermes/hermes-agent/venv/bin/python') + '" "' + join(home,'.hermes/hermes-agent/hermes') + '" "$@"')) return self('hermes')
        if (file.muse) return self('muse', file.muse.version, file.muse.binary.fingerprint)
      }
    }
    return manual()
  }

  // 프로바이더 탭은 미설치 항목도 표시한다. 같은 npx를 쓰더라도 패키지 인자로 구분한다.
  async providers(defs: AgentDef[], hidden: Set<string>): Promise<ProviderCandidate[]> {
    return Promise.all(agentCatalog.map(async spec => {
      const base = { catalogId:spec.id, name:spec.name, command:spec.command, args:spec.args }
      const saved = defs.find(d => d.id === spec.id) ?? defs.find(d => catalogMatch(d)?.id === spec.id)
      const command = saved?.command ?? spec.command
      const active = await this.find(command)
      const local = active ?? await this.find(command,true)
      const safe = (file?: Executable) => file && file.path.length <= 200 ? file.path : null
      const bridge = saved && this.bridge(saved)
      const target = bridge ? await this.find(this.codexCommand) : local
      const path = !local || !target || missingBody(spec.id, target) || (bridge && runnerOf(target)) ? null : safe(target)
      if (saved) {
        const restore = hidden.has(saved.id)
        const runner = (!bridge || !path) && local && runnerOf(local)
        return { ...base, command:safe(local) ?? command, args:saved.args, path, registered:saved.id, hidden:restore,
          ...(restore && {presetId:saved.id}), ...(!active && path && !restore && {connectPath:true}),
          ...(runner && {runner}) }
      }
      if (path && local && !runnerOf(local)) return { ...base, command:path, path }
      if (spec.runner) {
        const launcher = safe(await this.find(spec.runner.command,true))
        if (launcher) return { ...base, path:launcher, command:launcher, args:spec.runner.args, runner:spec.runner.command }
      }
      return { ...base, path:null }
    }))
  }

  // 파일만 확인한다. --help나 --version도 탐색 중에는 절대 실행하지 않는다.
  async candidates(defs: AgentDef[], hidden: Set<string>, query = ''): Promise<CliCandidate[]> {
    const list: CliCandidate[] = []
    const seen = new Set<string>()
    const add = (item: CliCandidate, actual: string) => {
      // 등록 항목은 실행 파일을 공유해도 인자와 설정이 별개다. 새 후보의 중복만 제거한다.
      if (!item.registered && seen.has(actual)) return
      list.push(item)
      seen.add(actual)
    }
    for (const def of defs) {
      const active = await this.find(def.command)
      const file = active && missingBody(def.id, active) ? undefined : active ?? await this.alternative(def)
      const restore = hidden.has(def.id)
      if (!file && !restore) continue
      const { id, command, name, args } = def
      if (file && !active && !restore) {
        add({ name, args, command: file.path, path: file.path, registered:id, connectPath:true }, file.actual)
      } else {
        add({ name, args, command, path: file?.path ?? null, registered: id, presetId: restore ? id : undefined, hidden: restore }, (this.bridge(def) ? id : file?.actual) ?? id)
      }
    }
    const names = new Map(catalog.map(([command, name, ...args]) => [command, { name, args }]))
    const extra = new Set<string>()
    const exact = query.trim()
    if (safeName(exact) && !defs.some(a => basename(a.command) === exact)) extra.add(exact)
    const dirs = await Promise.all(this.searchDirs.slice(0, 96).map(async dir => {
      try { return await readdir(dir) } catch { return [] }
    }))
    for (const entries of dirs) {
      for (const name of entries) {
        if (extra.size >= 100) break
        if (safeName(name) && /-acp(?:-server)?$/.test(name)) extra.add(name)
      }
    }
    for (const name of extra) if (!names.has(name)) names.set(name,{ name, args: [] })
    await Promise.all(Array.from(names, async ([command, item]) => {
      const file = await this.find(command, true)
      if (!file || file.path.length > 200 || runnerOf(file) || missingBody(command, file)) return
      if (command === 'hermes-acp' && list.some(c => c.registered === 'hermes' && c.path)) return
      add({ ...item, command: file.path, path: file.path, manual: extra.has(command) && !catalog.some(c => c[0] === command) }, file.actual)
    }))
    return list.sort((a,b) => Number(!!a.registered && !a.hidden) - Number(!!b.registered && !b.hidden) || a.name.localeCompare(b.name))
  }
}
