import { constants } from 'node:fs'
import { access, lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path'
import { agentCatalog, catalogMatch } from '../shared/agent-catalog'
import type { CliCandidate, CliInstallation, ProviderCandidate } from '../shared/cli'
import type { AgentDef } from './agents'
import { updateCommandText } from './cli-installer'

export type ScanRoots = { home: string; prefixes: string[] }
export const defaultRoots = (): ScanRoots => ({ home: homedir(), prefixes: ['/opt/homebrew', '/usr/local'] })
export type Installer = { kind: 'npm' | 'brew' | 'cask' | 'claude' | 'codex' | 'agy' | 'hermes' | 'muse' | 'opencode'; file: string; target: string; prefix: string; fingerprint: string }
export type Examined = { info: CliInstallation; installer?: Installer; actual?: string }
type Executable = { path: string; actual: string; fingerprint: string }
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
    return { path, actual, fingerprint: [actual, st.dev, st.ino, st.mtimeMs, st.size].join(':') }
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
const cleanVersion = (s: unknown): s is string => typeof s === 'string' && /^[0-9][0-9A-Za-z.+_-]{0,70}$/.test(s)
const beneath = (file: string, root: string) => file.startsWith(root + sep)
const unique = <T>(list: T[]) => [...new Set(list)]
const bin = (prefix: string) => join(prefix, 'bin')

export function cliDirectories(path: string, roots: ScanRoots = defaultRoots()) {
  const dirs = unique(path.split(delimiter).filter(safePath).map(normalize))
  const searchDirs = unique([...dirs, ...roots.prefixes.map(bin),
    ...['.local','.npm-global','.bun','.opencode'].map(dir => bin(join(roots.home, dir)))])
  return { dirs, searchDirs }
}

export class CliScanner {
  private readonly dirs: string[]
  private readonly searchDirs: string[]
  private readonly cache = new Map<string, Promise<Executable | undefined>>()
  constructor(path: string, private roots: ScanRoots = defaultRoots()) {
    const { dirs, searchDirs } = cliDirectories(path, roots)
    this.dirs = dirs
    this.searchDirs = searchDirs
  }
  private find(command: string, extra = false) {
    const key = (extra ? '+' : '') + command
    if (!this.cache.has(key)) this.cache.set(key, this.lookup(command, extra))
    return this.cache.get(key)!
  }
  private async lookup(command: string, extra: boolean) {
    if (isAbsolute(command)) return executable(command)
    if (!safeName(command)) return
    for (const dir of (extra || command === 'claude' ? this.searchDirs : this.dirs)) {
      const found = await executable(join(dir, command))
      if (found) return found
    }
  }

  async alternative(def: AgentDef) {
    if (isAbsolute(def.command) || await this.find(def.command)) return
    const file = await this.find(def.command,true)
    return file && file.path.length <= 200 ? file : undefined
  }

  // WWG의 Codex 프리셋은 별도 버전의 ACP 어댑터를 쓴다. npx 자체를 관리 대상으로 삼지 않는다.
  private bridge(def: AgentDef) {
    return def.id === 'codex' && def.command === 'npx' && def.args.some(a => a.startsWith('@agentclientprotocol/codex-acp@'))
  }

  async inspect(def: AgentDef): Promise<Examined> {
    const bridge = this.bridge(def)
    const file = await this.find(bridge ? 'codex' : def.command, bridge)
    const base: CliInstallation = { id: def.id, path: file?.path ?? null, source: '직접 관리', busy: false, update: false, uninstall: false }
    if (!file) return { info: { ...base, note: bridge ? 'Codex 본체를 찾지 못했습니다. npx 어댑터는 별도로 관리합니다.' : '실행 파일을 찾지 못했습니다.' } }
    const info = (installer: Installer, version?: string): Examined => {
      const { kind, target } = installer
      const source = kind === 'npm' ? 'npm' : kind === 'brew' || kind === 'cask' ? 'Homebrew' : '자체 업데이트'
      const managed = source !== '자체 업데이트'
      const trash = kind === 'codex' ? 'link' : ['agy','hermes','muse'].includes(kind) ? 'file' : undefined
      return { installer, actual: file.actual, info: { ...base, source, version, package: managed ? target : undefined,
        update: true, updateCommand: updateCommandText(installer), uninstall: managed, trash,
        note: bridge ? 'Codex 본체만 관리합니다. WWG의 ACP 어댑터는 유지됩니다.'
          : kind === 'hermes' ? 'Hermes는 업데이트 전에 백업하고 설정 마이그레이션과 로컬 변경 복구를 자동 승인합니다. 게이트웨이는 재시작하지 않습니다.'
          : kind === 'npm' ? '최신 버전을 먼저 조회한 뒤 새 버전이 있을 때만 해당 버전을 지정해 설치합니다.' : undefined } }
    }
    const name = basename(file.path)
    if (catalogMatch(def)?.runner?.command === name) {
      return { info:{ ...base, note:name + '로 버전을 지정해 실행합니다. 공용 실행기는 업데이트하거나 삭제하지 않습니다.' } }
    }
    const prefix = dirname(dirname(file.path))
    const { home, prefixes } = this.roots
    if (safeName(name) && dirname(file.path) === bin(prefix)) {
      const cask = beneath(file.actual, join(prefix, 'Caskroom'))
      const brewDir = join(prefix, cask ? 'Caskroom' : 'Cellar')
      const packages = cask ? casks : formulas
      if (prefixes.includes(prefix) && beneath(file.actual, brewDir) && Object.hasOwn(packages, name)) {
        const [pkg, version] = file.actual.slice(brewDir.length + 1).split(sep)
        const brew = await this.find(join(bin(prefix), 'brew'))
        if (brew && beneath(brew.actual, prefix) && packages[name].includes(pkg) && cleanVersion(version)) {
          let target = pkg
          if (!cask && Object.hasOwn(taps, pkg)) {
            const receipt = await metadata(join(brewDir, pkg, version, 'INSTALL_RECEIPT.json'))
            const tap = receipt?.source?.tap
            if (tap === taps[pkg]) target = taps[pkg] + '/' + pkg
            else if (tap && tap !== 'homebrew/core') {
              return { actual: file.actual, info: { ...base, version, note: '다른 Homebrew 저장소에서 설치한 패키지입니다. 설치한 저장소에서 직접 관리하세요.' } }
            }
          }
          return info({ kind: cask ? 'cask' : 'brew', file: brew.path, target, prefix, fingerprint: file.fingerprint + brew.fingerprint }, version)
        }
      }
      // 전역 링크, 패키지 이름, bin 항목과 실제 파일이 모두 일치하는 경우만 허용한다.
      const userPrefixes = [join(home, '.npm-global'), join(home, '.local')]
      if ((prefixes.includes(prefix) || userPrefixes.includes(prefix) || /^\.nvm\/versions\/node\/v[\d.]+$/.test(prefix.slice(home.length + 1)) && beneath(prefix, home)) &&
          Object.hasOwn(npmOwners, name)) {
        for (const owner of npmOwners[name]) {
          const folder = join(prefix, 'lib/node_modules', owner)
          if (!beneath(file.actual, folder)) continue
          const meta = await metadata(join(folder, 'package.json'))
          const entry = typeof meta?.bin === 'string' ? meta.bin : meta?.bin?.[name]
          if (meta?.name !== owner || !cleanVersion(meta.version) || typeof entry !== 'string' || resolve(folder, entry) !== file.actual) continue
          for (const parent of unique([prefix, ...prefixes])) {
            const npm = await this.find(join(bin(parent), 'npm'))
            if (npm && (npm.actual === join(parent, 'lib/node_modules/npm/bin/npm-cli.js') ||
              beneath(npm.actual, join(parent, 'Cellar')) && npm.actual.endsWith('/npm/bin/npm-cli.js'))) {
              return info({ kind: 'npm', file: npm.path, target: owner, prefix, fingerprint: file.fingerprint + npm.fingerprint + meta.version }, meta.version)
            }
          }
        }
      }
      const self = (kind: 'claude' | 'codex' | 'agy' | 'muse' | 'hermes' | 'opencode', version?: string, extra = '') =>
        info({ kind, file: file.path, target: name, prefix, fingerprint: file.fingerprint + extra }, version)
      if (prefix === join(home, '.opencode') && name === 'opencode' && file.path === file.actual) return self('opencode')
      if (prefix === join(home, '.local')) {
        if (name === 'claude' && dirname(file.actual) === join(home, '.local/share/claude/versions') && cleanVersion(basename(file.actual))) {
          return self('claude', basename(file.actual))
        }
        if (name === 'codex' && beneath(file.actual, join(home, '.codex/packages/standalone/releases')) &&
            (await lstat(file.path).catch(()=>null))?.isSymbolicLink() && (await realpath(dirname(file.path)).catch(()=>'')) === dirname(file.path)) {
          const root = dirname(dirname(file.actual))
          const meta = await metadata(join(root, 'codex-package.json'))
          if (meta?.variant === 'codex' && meta.entrypoint === 'bin/codex' && cleanVersion(meta.version) &&
            file.actual === join(root, 'bin/codex')) return self('codex', meta.version)
        }
        if (file.path === file.actual) {
          if (name === 'agy') return self('agy')
          if (name === 'hermes' && (await smallFile(file.path)).includes('exec "' + join(home,'.hermes/hermes-agent/venv/bin/python') + '" "' + join(home,'.hermes/hermes-agent/hermes') + '" "$@"')) return self('hermes')
          if (name === 'muse') {
            const body = await smallFile(file.path)
            if (body.includes('MUSE_LAUNCHER_INSTALL:-0') && body.includes('update_binary "$dir"') && body.includes('muse-stable')) {
              const version = (await smallFile(join(bin(prefix), '.muse-version'))).trim()
              const binary = cleanVersion(version) && await executable(join(bin(prefix), 'muse-bin-' + version))
              return binary ? self('muse', version, binary.fingerprint) : self('muse')
            }
          }
        }
      }
    }
    return { actual: file.actual, info: { ...base, note: '설치 출처를 확인할 수 없어 자동 업데이트와 Mac에서 제거를 지원하지 않습니다.' } }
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
      const path = saved && this.bridge(saved) && !await this.find('codex',true) ? null : safe(local)
      if (saved) {
        const restore = hidden.has(saved.id)
        return { ...base, command:path ?? command, args:saved.args, path, registered:saved.id, hidden:restore,
          ...(restore && {presetId:saved.id}), ...(!active && path && !restore && {connectPath:true}),
          ...(spec.runner && basename(command) === spec.runner.command && {runner:spec.runner.command}) }
      }
      if (path) return { ...base, command:path, path }
      if (spec.runner) {
        const launcher = safe(await this.find(spec.runner.command,true))
        if (launcher) return { ...base, path:launcher, command:launcher, args:spec.runner.args, runner:spec.runner.command }
      }
      return { ...base, path:null }
    }))
  }

  // 디렉터리의 이름만 읽는다. --help나 --version도 탐색 중에는 절대 실행하지 않는다.
  async candidates(defs: AgentDef[], hidden: Set<string>, query = ''): Promise<CliCandidate[]> {
    const list: CliCandidate[] = []
    const seen = new Set<string>()
    const add = (item: CliCandidate, actual: string) => {
      if (seen.has(actual)) return
      list.push(item)
      seen.add(actual)
    }
    for (const def of defs) {
      const active = await this.find(def.command)
      const file = active ?? await this.alternative(def)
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
      if (!file || file.path.length > 200) return
      if (command === 'hermes-acp' && list.some(c => c.registered === 'hermes' && c.path)) return
      add({ ...item, command: file.path, path: file.path, manual: extra.has(command) && !catalog.some(c => c[0] === command) }, file.actual)
    }))
    return list.sort((a,b) => Number(!!a.registered && !a.hidden) - Number(!!b.registered && !b.hidden) || a.name.localeCompare(b.name))
  }
}
