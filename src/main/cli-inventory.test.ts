import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { AGENT_PRESETS, createAgentStore, createSessionIndex } from './agents'
import { CliScanner } from './cli-inventory'

const execFile = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async importOriginal => ({ ...await importOriginal<typeof import('node:child_process')>(), execFile }))
const native = Buffer.from('cffaedfe0c0000010000000002000000', 'hex')
const folders: string[] = []
afterEach(() => {
  execFile.mockReset()
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true })
})
const preset = (id: string) => AGENT_PRESETS.find(def => def.id === id)!

function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'wwg-inventory-')))
  folders.push(home)
  const prefix = join(home, 'brew')
  const roots = { home, prefixes: [prefix] }
  const bin = join(home, '.local/bin')
  const path = [bin, join(prefix, 'bin')].join(delimiter)
  const marker = join(home, 'executed')
  function file(path: string, text: string | Buffer = '#!/bin/sh\n: > "' + marker + '"\nexit 77\n') {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text, { mode: 0o755 })
    return path
  }
  function link(target: string, path: string) {
    mkdirSync(dirname(path), { recursive: true })
    if (existsSync(path)) unlinkSync(path)
    symlinkSync(target, path)
    return path
  }
  const cli = (name: string) => join(bin, name)
  const scanner = new CliScanner(path, roots)
  return { home, prefix, roots, bin, path, marker, file, link, cli, scanner }
}

test('같은 npx를 쓰는 등록 항목과 uvx를 구분하고 지정 버전을 설치 버전으로 표시하지 않는다', async () => {
  const f = fixture()
  f.file(f.cli('npx'))
  f.file(f.cli('uvx'))
  const store = createAgentStore(join(f.home, 'agents.json'), f.path, createSessionIndex(join(f.home, 'sessions.json')), { roots: f.roots })
  const manager = { busyAgent: () => false, agentChanged: vi.fn() }
  const ids = ['auggie', 'cline', 'fast-agent']
  const providers = (await store.maintenance.inventory(manager)).providers
  for (const id of ids) {
    const item = providers.find(p => p.catalogId === id)!
    expect(await store.save(item, async () => true, manager)).toBe(true)
  }
  const inventory = await store.maintenance.inventory(manager)
  for (const id of ids) {
    const runner = id === 'fast-agent' ? 'uvx' : 'npx'
    const row = inventory.installed.find(i => i.id === id)!
    expect(row).toMatchObject({ installation: 'runner', path: f.cli(runner), runner, update: false, uninstall: false })
    expect(row.version).toBeUndefined()
    expect(row.versionSource).toBeUndefined()
    expect(inventory.candidates.some(c => c.registered === id)).toBe(true)
    expect(inventory.providers.find(p => p.catalogId === id)).toMatchObject({ registered: id, runner })
  }
  expect(existsSync(f.marker)).toBe(false)
})

test('Codex의 절대 경로 npx와 PATH의 본체를 따로 추적하고 PATH 밖 사본은 사용하지 않는다', async () => {
  const f = fixture()
  const command = f.file(f.cli('npx'))
  const def = { ...preset('codex'), command }
  const codex = f.cli('codex')
  const release = (version: string) => {
    const root = join(f.home, '.codex/packages/standalone/releases', version)
    f.file(join(root, 'codex-package.json'), JSON.stringify({ variant: 'codex', entrypoint: 'bin/codex', version }))
    f.link(f.file(join(root, 'bin/codex')), codex)
  }
  release('1.2.3')
  const outside = new CliScanner(join(f.home, 'other'), f.roots)
  expect((await outside.inspect(def)).info).toMatchObject({ installation: 'runner', runner: 'npx', path: null, update: false })
  expect((await outside.providers([def], new Set())).find(p => p.catalogId === 'codex')?.path).toBeNull()
  const { info } = await f.scanner.inspect(def)
  expect(info).toMatchObject({ installation: 'installed', path: codex, version: '1.2.3', versionSource: 'package', trash: 'link' })
  const key = await f.scanner.connectionKey(def, info)
  release('1.2.4')
  expect(await f.scanner.connectionKey(def)).not.toBe(key)
  expect((await f.scanner.inspect(def)).info.version).toBe('1.2.4')
  unlinkSync(command)
  expect(await f.scanner.connectionKey(def)).toBeUndefined()
  expect((await f.scanner.inspect(def)).info.installation).toBe('missing')
  expect(existsSync(f.marker)).toBe(false)
})

test('등록한 실행기 별칭과 카탈로그 밖 인자도 본체로 오인하거나 자동 실행하지 않는다', async () => {
  const f = fixture()
  const runner = f.link(f.file(join(f.home, 'npm/bin/npx-cli.js')), f.cli('npx'))
  const alias = f.link(runner, f.cli('my-acp'))
  const def = { id: 'custom', name: 'Custom', command: alias, args: ['-y', 'custom@1.2.3'] }
  const row = await f.scanner.inspect(def)
  expect(row.info).toMatchObject({ installation: 'runner', runner: 'npx', path: alias })
  expect(row.installer).toBeUndefined()
  const key = await f.scanner.connectionKey(def)
  expect(await f.scanner.connectionKey({ ...def, args: ['-y', 'other@1.2.3'] })).not.toBe(key)
  unlinkSync(runner)
  expect((await f.scanner.inspect(def)).info).toMatchObject({ installation: 'missing', path: null })
  expect(existsSync(f.marker)).toBe(false)
})

test('CODEX_PATH가 있으면 PATH의 다른 사본으로 대체하거나 그 사본을 관리하지 않는다', async () => {
  const f = fixture()
  const runner = f.file(f.cli('npx'))
  f.file(f.cli('codex'))
  const def = preset('codex')
  const target = f.link(f.file(join(f.prefix, 'Caskroom/codex/0.135.0/codex')), join(f.home, 'selected/bin/codex'))
  f.file(join(f.prefix, 'bin/brew'))
  const scanner = new CliScanner(f.path, f.roots, target)
  const row = await scanner.inspect(def)
  expect(row.info).toMatchObject({ path: target, version: '0.135.0', versionSource: 'path', update: false })
  expect((await scanner.providers([def], new Set())).find(p => p.catalogId === 'codex')).toMatchObject({ path: target, command: runner })
  const key = await scanner.connectionKey(def, row.info)
  f.file(f.cli('codex'), 'other copy')
  expect(await scanner.connectionKey(def)).toBe(key)
  unlinkSync(target)
  expect((await scanner.inspect(def)).info).toMatchObject({ path: null, installation: 'runner', runner: 'npx' })
  expect(await scanner.connectionKey(def)).not.toBe(key)
  expect(execFile).not.toHaveBeenCalled()
})

test('실행기로 향하는 링크를 감지된 로컬 하네스로 제안하지 않는다', async () => {
  const f = fixture()
  const npx = f.file(f.cli('npx'))
  f.link(npx, f.cli('gemini'))
  f.link(npx, f.cli('custom-acp'))
  const providers = await f.scanner.providers([], new Set())
  expect(providers.find(p => p.catalogId === 'gemini')).toMatchObject({ runner: 'npx', command: npx })
  expect(await f.scanner.candidates([], new Set())).toEqual([])
  expect(execFile).not.toHaveBeenCalled()
})

test('Codex 본체 경로가 ACP 어댑터를 가리키면 npx만 감지하고 어댑터 자체는 별도 후보로 남긴다', async () => {
  const f = fixture()
  const def = preset('codex')
  const npx = f.file(f.cli('npx'))
  const adapter = f.file(f.cli('codex-acp'), native)
  const codex = f.link(adapter, f.cli('codex'))
  const packageEntry = f.file(join(f.prefix, 'lib/node_modules/@agentclientprotocol/codex-acp/dist/index.js'))
  for (const scanner of [f.scanner, new CliScanner(f.path, f.roots, adapter), new CliScanner(f.path, f.roots, packageEntry)]) {
    const row = await scanner.inspect(def, true)
    expect(row.info).toMatchObject({ installation: 'runner', path: null, runner: 'npx', update: false, uninstall: false })
    expect(row.info.version).toBeUndefined()
    expect(row.installer).toBeUndefined()
    const providers = await scanner.providers([def], new Set())
    expect(providers.find(p => p.catalogId === 'codex')).toMatchObject({ command: npx, path: null, runner: 'npx' })
  }
  expect((await f.scanner.providers([], new Set())).find(p => p.catalogId === 'codex')?.path).toBeNull()
  const found = await f.scanner.candidates([def], new Set(), 'codex')
  expect(found.some(c => c.path === codex)).toBe(false)
  expect(found.some(c => c.path === adapter)).toBe(true)
  const direct = { ...def, command: 'codex', args: [] }
  expect((await f.scanner.inspect(direct)).info.installation).toBe('missing')
  expect((await f.scanner.candidates([direct], new Set())).some(c => c.path === codex)).toBe(false)
  expect(await new CliScanner('', f.roots).alternative(direct)).toBeUndefined()
  const key = await f.scanner.connectionKey(def)
  f.link(f.file(join(f.home, 'other/codex')), codex)
  expect((await f.scanner.inspect(def)).info.installation).toBe('installed')
  expect(await f.scanner.connectionKey(def)).not.toBe(key)
  expect(execFile).not.toHaveBeenCalled()
})

test('Claude는 PATH 첫 실행 파일, 기본 위치의 링크 대상, 실행 권한 변경을 차례로 반영한다', async () => {
  const f = fixture()
  const first = f.file(join(f.home, 'custom bin/claude'))
  const scanner = new CliScanner(dirname(first), f.roots)
  const def = preset('claude')
  const fallback = f.link(f.file(join(f.home, '.local/share/claude/versions/2.1.22')), f.cli('claude'))
  expect((await scanner.inspect(def)).info).toMatchObject({ installation: 'installed', path: first, versionIssue: expect.any(String) })
  chmodSync(first, 0o644)
  expect((await scanner.inspect(def)).info).toMatchObject({ path: fallback, version: '2.1.22', versionSource: 'path', update: true })
  unlinkSync(fallback)
  expect((await scanner.inspect(def)).info).toMatchObject({ installation: 'missing', path: null })
  expect(existsSync(f.marker)).toBe(false)
})

test('관리 도구가 없어도 실제 npm 진입점과 Homebrew 버전을 읽고 관리 권한을 넓히지 않는다', async () => {
  const f = fixture()
  const folder = join(f.prefix, 'lib/node_modules/@deepseek-ai/dsh')
  const manifest = (name: string, bin: string) => f.file(join(folder, 'package.json'), JSON.stringify({ name, version: '0.3.1-rc.2', bin: { dsh: bin } }))
  const entry = f.file(join(folder, 'lib/start.js'))
  const alias = f.link(entry, f.cli('dsh'))
  manifest('@deepseek-ai/dsh', './lib/start.js')
  const def = preset('deepseek')
  const row = await f.scanner.inspect(def)
  expect(row.info).toMatchObject({ path: alias, version: '0.3.1-rc.2', versionSource: 'package', update: false, uninstall: false })
  expect(row.installer).toBeUndefined()
  for (const [name, bin] of [['wrong', 'lib/start.js'], ['@deepseek-ai/dsh', 'other.js']]) {
    manifest(name, bin)
    const { info } = await f.scanner.inspect(def)
    expect(info.version).toBeUndefined()
    expect(info.versionIssue).toBeTruthy()
  }
  f.link(f.file(join(f.prefix, 'Cellar/opencode-v2/2.5.1_2/bin/opencode')), join(f.prefix, 'bin/opencode'))
  expect((await f.scanner.inspect(preset('opencode'))).info).toMatchObject({ version: '2.5.1_2', versionSource: 'path', update: false })
  expect(existsSync(f.marker)).toBe(false)
})

test('직접 등록한 npm 패키지는 실제 bin 링크가 일치할 때만 버전을 읽고 자동 관리하지 않는다', async () => {
  const f = fixture()
  const folder = join(f.prefix, 'lib/node_modules/@local/my-agent')
  const command = f.link(f.link(f.file(join(folder, 'main.js')), join(folder, 'bin/cli')), join(f.prefix, 'bin/my-acp'))
  const def = { id: 'mine', name: 'Local', command, args: ['--acp'] }
  f.link(f.file(join(f.prefix, 'lib/node_modules/npm/bin/npm-cli.js')), join(f.prefix, 'bin/npm'))
  for (const [entry, version, expected] of [
    ['bin/cli', '2.3.4', '2.3.4'], ['main.js', '3.0.0', '3.0.0'],
    ['other.js', '4.0.0', undefined], ['main.js', '1not-a-version', undefined],
  ]) {
    f.file(join(folder, 'package.json'), JSON.stringify({ name: '@local/my-agent', bin: { 'my-acp': entry }, version }))
    const { info, installer } = await f.scanner.inspect(def)
    expect(info.version).toBe(expected)
    expect(info.versionSource).toBe(expected ? 'package' : undefined)
    expect(info.update || info.uninstall).toBe(false)
    expect(installer).toBeUndefined()
  }
  expect(execFile).not.toHaveBeenCalled()
})

test('agents.json의 프리셋 복제와 절대 경로 재정의는 버전 확인을 요청해도 실행하지 않는다', async () => {
  const f = fixture()
  const command = f.file(join(f.prefix, 'bin/agy'), native)
  f.file(f.cli('opencode'), native)
  f.file(f.cli('npx'))
  f.file(f.cli('codex'), native)
  const agents = [{ ...preset('antigravity'), command }, preset('opencode'), preset('codex')]
  const config = f.file(join(f.home, 'agents.json'), JSON.stringify({ agents }))
  const store = createAgentStore(config, f.path, createSessionIndex(join(f.home, 'sessions.json')), { roots: f.roots })
  execFile.mockImplementation((_file, _args, _options, done) => { done(null, '1.2.3', ''); return {} })
  for (const { id } of agents) {
    const saved = store.all.find(def => def.id === id)!
    expect(saved).not.toBe(preset(id))
    const { info } = await f.scanner.inspect(saved, true)
    expect(info.installation).toBe('installed')
    expect(info.version).toBeUndefined()
    expect(info.versionIssue).toBeTruthy()
  }
  await store.maintenance.inventory({ busyAgent: () => false, agentChanged: vi.fn() })
  expect(execFile).not.toHaveBeenCalled()
})

test('숨김 항목과 검색, 기본 파일 확인은 직접 설치된 프리셋도 실행하지 않는다', async () => {
  const f = fixture()
  f.file(f.cli('agy'), native)
  const config = f.file(join(f.home, 'agents.json'), JSON.stringify({ agents: [], hidden: ['antigravity'] }))
  const store = () => createAgentStore(config, f.path, createSessionIndex(join(f.home, 'sessions.json')), { roots: f.roots })
  const manager = { busyAgent: () => false, agentChanged: vi.fn() }
  execFile.mockImplementation((_file, _args, _options, done) => { done(new Error(), '', ''); return {} })
  const hidden = await store().maintenance.inventory(manager)
  expect(hidden.installed.some(row => row.id === 'antigravity')).toBe(false)
  f.file(config, JSON.stringify({ agents: [] }))
  const visible = store()
  for (const search of ['agy', 'other', '']) await visible.maintenance.inventory(manager, search)
  await f.scanner.inspect(preset('antigravity'))
  await f.scanner.connectionKey(preset('antigravity'))
  expect(execFile).not.toHaveBeenCalled()
  execFile.mockImplementationOnce((_file, _args, _options, done) => { done(null, 'agy 1.2.3', ''); return {} })
  const inventory = await visible.maintenance.inventory(manager)
  expect(inventory.installed.find(row => row.id === 'antigravity')).toMatchObject({ version: '1.2.3', versionSource: 'cli' })
  expect(execFile).toHaveBeenCalledTimes(1)
})

test('직접 설치한 기본 CLI는 활성 경로에 --version만 전달하고 본체의 출력만 읽는다', async () => {
  const f = fixture()
  const path = f.file(f.cli('agy'), native)
  f.file(f.cli('npx'))
  const codex = f.file(f.cli('codex'), native)
  const defs = [preset('antigravity'), preset('codex')]
  await f.scanner.candidates(defs, new Set(), 'agy')
  await f.scanner.providers(defs, new Set())
  expect(execFile).not.toHaveBeenCalled()
  execFile.mockImplementation((file, _args, _options, done) => {
    if (file === path) done(null, '', '\x1b[1magy v1.5.0-rc.2\x1b[0m\n')
    else done(null, 'codex-cli 0.123.4\n', 'warning: node v22.1.0')
    return {}
  })
  const agy = await f.scanner.inspect(defs[0], true)
  expect(agy.info).toMatchObject({ path, version: '1.5.0-rc.2', versionSource: 'cli', installation: 'installed', update: true })
  expect(agy.info.versionIssue).toBeUndefined()
  const row = await f.scanner.inspect(defs[1], true)
  expect(row.info).toMatchObject({ path: codex, version: '0.123.4', versionSource: 'cli', update: false, uninstall: false })
  expect(row.installer).toBeUndefined()
  expect(execFile.mock.calls.map(([file, args]) => [file, args])).toEqual([[path, ['--version']], [codex, ['--version']]])
  for (const [, , options] of execFile.mock.calls) {
    expect(options.shell).toBe(false)
    expect(options.timeout).toBeGreaterThan(0)
    expect(options.maxBuffer).toBeLessThanOrEqual(64 * 1024)
    expect(options.env).not.toHaveProperty('NODE_OPTIONS')
    expect(options.env).not.toHaveProperty('OPENAI_API_KEY')
  }
})

test('기본 위치끼리 연결한 OpenCode 링크는 검증된 대상의 버전만 확인하고 업데이트 권한은 주지 않는다', async () => {
  const f = fixture()
  const def = preset('opencode')
  const binary = f.file(join(f.home, '.opencode/bin/opencode'), native)
  const link = f.link(binary, f.cli('opencode'))
  execFile.mockImplementationOnce((_file, _args, _options, done) => {
    done(null, 'opencode v2.6.3', '')
    return {}
  })
  const row = await f.scanner.inspect(def, true)
  expect(row.info).toMatchObject({ path: link, update: false, uninstall: false, version: '2.6.3', versionSource: 'cli' })
  expect(row.actual).toBe(binary)
  expect(row.installer).toBeUndefined()
  expect(execFile.mock.calls[0].slice(0, 2)).toEqual([binary, ['--version']])
  f.link(f.file(join(f.home, 'other/opencode'), native), link)
  expect((await f.scanner.inspect(def, true)).info.version).toBeUndefined()
  expect(execFile).toHaveBeenCalledTimes(1)
})

test('같은 설치본의 조회는 공유하고 실패 후 재시도와 같은 경로의 파일 교체를 반영한다', async () => {
  const f = fixture()
  const def = preset('claude')
  const path = f.file(f.cli('claude'), native)
  const read = async () => (await new CliScanner(f.path, f.roots).inspect(def, true)).info
  execFile.mockImplementationOnce((_file, _args, _options, done) => {
    done({ killed: true }, '2.0.0 (Claude Code)', '')
    return {}
  })
  const timeout = await read()
  expect(timeout.version).toBeUndefined()
  expect(timeout.versionIssue).toContain('시간')
  let version = '2.0.1'
  execFile.mockImplementation((_file, _args, _options, done) => {
    done(null, version + ' (Claude Code)', '')
    return {}
  })
  const rows = await Promise.all([read(), read()])
  expect(rows.map(row => row.version)).toEqual(['2.0.1', '2.0.1'])
  expect((await read()).version).toBe('2.0.1')
  expect(execFile).toHaveBeenCalledTimes(2)
  version = '2.0.2'
  f.file(path, Buffer.concat([native, Buffer.from('replacement')]))
  expect((await read()).version).toBe('2.0.2')
  expect(execFile).toHaveBeenCalledTimes(3)
})

test('같은 파일의 버전 조회 실패 후 성공은 연결을 유지하고 실제 교체만 다시 확인한다', async () => {
  const f = fixture()
  const def = preset('antigravity')
  const path = f.file(f.cli('agy'), native)
  const { maintenance } = createAgentStore(join(f.home, 'agents.json'), f.path, createSessionIndex(join(f.home, 'sessions.json')), { roots: f.roots })
  const manager = { busyAgent: () => false, agentChanged: vi.fn(), cliModels: vi.fn(async () => []) }
  const row = async (query?: string) => (await maintenance.inventory(manager, query)).installed.find(item => item.id === def.id)!
  execFile.mockImplementationOnce((_file, _args, _options, done) => { done(new Error(), '', ''); return {} })
    .mockImplementation((_file, _args, _options, done) => { done(null, 'agy 1.2.3', ''); return {} })
  const first = await row()
  expect(first.versionIssue).toContain('실패')
  const key = await f.scanner.connectionKey(def, first)
  expect(key).toBeTruthy()
  const report = await maintenance.manage('checkSelected', [def.id], async () => true, manager)
  expect(report.results[0].state).toBe('connected')
  expect(execFile).toHaveBeenCalledTimes(1)
  const next = await row()
  expect(next).toMatchObject({ version: '1.2.3', versionSource: 'cli', connection: { state: 'connected' } })
  expect(await f.scanner.connectionKey(def, next)).toBe(key)
  expect(await f.scanner.connectionKey(def)).toBe(key)
  expect((await row('agy')).connection).toEqual(next.connection)
  f.file(path, Buffer.concat([native, Buffer.from('replacement')]))
  expect(await f.scanner.connectionKey(def)).not.toBe(key)
  expect((await row('agy')).connection).toBeUndefined()
  expect(manager.cliModels).toHaveBeenCalledTimes(1)
  expect(execFile).toHaveBeenCalledTimes(2)
})

test('Muse는 런처의 버전 파일만 신뢰하지 않고 같은 버전의 활성 바이너리 교체도 감지한다', async () => {
  const f = fixture()
  const def = preset('muse')
  f.file(f.cli('muse'), 'MUSE_LAUNCHER_INSTALL:-0\nupdate_binary "$dir"\nmuse-stable')
  f.file(f.cli('.muse-version'), '1.5.1-R10.1\n')
  const binary = f.file(f.cli('muse-bin-1.5.1-R10.1'))
  const { info } = await f.scanner.inspect(def)
  expect(info).toMatchObject({ installation: 'installed', version: '1.5.1-R10.1', versionSource: 'package' })
  const key = await f.scanner.connectionKey(def, info)
  f.file(binary, 'replacement')
  expect(await f.scanner.connectionKey(def)).not.toBe(key)
  unlinkSync(binary)
  const { info: missing, installer } = await f.scanner.inspect(def)
  expect(missing).toMatchObject({ installation: 'missing', path: f.cli('muse'), update: false, uninstall: false })
  expect(installer).toBeUndefined()
  expect(missing.updateCommand).toBeUndefined()
  expect(missing.version).toBeUndefined()
  expect(missing.versionIssue).toBeTruthy()
  expect(await f.scanner.connectionKey(def)).toBeUndefined()
  expect((await f.scanner.providers([def], new Set())).find(p => p.catalogId === 'muse')?.path).toBeNull()
  expect((await f.scanner.candidates([def], new Set())).some(c => c.registered === 'muse')).toBe(false)
  expect(await new CliScanner('', f.roots).alternative(def)).toBeUndefined()
  const store = createAgentStore(join(f.home, 'agents.json'), f.path, createSessionIndex(join(f.home, 'sessions.json')), { roots: f.roots })
  const manager = { busyAgent: () => false, agentChanged: vi.fn(), cliModels: vi.fn(async () => []) }
  const report = await store.maintenance.manage('checkSelected', ['muse'], async () => true, manager)
  expect(report.results[0].state).toBe('skipped')
  expect(manager.cliModels).not.toHaveBeenCalled()
  f.file(binary)
  const restored = await f.scanner.inspect(def)
  expect(restored.info).toMatchObject({ installation: 'installed', version: '1.5.1-R10.1', update: true })
  expect(restored.installer?.kind).toBe('muse')
  expect(execFile).not.toHaveBeenCalled()
})

test('Muse 런처로 연결된 별칭은 실제 설치 폴더의 본체만 읽고 업데이트와 삭제를 제안하지 않는다', async () => {
  const f = fixture()
  const def = preset('muse')
  const launcher = f.file(f.cli('muse'), 'MUSE_LAUNCHER_INSTALL:-0\nupdate_binary "$dir"\nmuse-stable')
  const alias = f.link(launcher, join(f.prefix, 'bin/muse'))
  const path = [dirname(alias), f.bin].join(delimiter)
  const scanner = new CliScanner(path, f.roots)
  f.file(join(dirname(alias), '.muse-version'), '9.9.9')
  f.file(join(dirname(alias), 'muse-bin-9.9.9'))
  f.file(f.cli('.muse-version'), '1.2.3')
  const binary = f.cli('muse-bin-1.2.3')
  const store = createAgentStore(join(f.home, 'agents.json'), path, createSessionIndex(join(f.home, 'sessions.json')), { roots:f.roots })
  const location = () => store.settings().find(a => a.id === 'muse')
  const manager = { busyAgent: () => false, agentChanged:vi.fn(), cliModels:vi.fn(async () => []) }
  for (const target of [undefined, launcher, f.file(f.cli('npx'))]) {
    if (target) f.link(target, binary)
    expect((await scanner.inspect(def, true)).info).toMatchObject({ installation:'missing', path:alias, update:false })
    expect(location()).toMatchObject({ installed:false, enabled:false })
    expect((await scanner.providers([def], new Set())).find(c => c.catalogId === 'muse')?.path).toBeNull()
    expect(await scanner.connectionKey(def)).toBeUndefined()
    expect((await store.maintenance.manage('checkSelected', ['muse'], async () => true, manager)).results[0].state).toBe('skipped')
  }
  unlinkSync(binary)
  f.file(binary)
  const row = await scanner.inspect(def, true)
  expect(row.info).toMatchObject({ installation:'installed', path:alias, version:'1.2.3', versionSource:'package', update:false, uninstall:false })
  expect(row.installer).toBeUndefined()
  expect(location()).toMatchObject({ installed:true, enabled:true })
  const key = await scanner.connectionKey(def)
  f.file(binary, 'replacement')
  expect(await scanner.connectionKey(def)).not.toBe(key)
  expect(manager.cliModels).not.toHaveBeenCalled()
  expect(execFile).not.toHaveBeenCalled()
  expect(existsSync(f.marker)).toBe(false)
})

test('이름을 흉내 낸 등록 항목, 변경한 인자, 스크립트, 외부 링크와 공용 실행기는 실행하지 않는다', async () => {
  const f = fixture()
  const path = f.file(f.cli('agy'), native)
  const def = preset('antigravity')
  const custom = f.file(join(f.home, 'other/agy'), native)
  const cases = [
    { ...def, id: 'mine', command: path }, { ...def, command: custom }, { ...def, args: ['update'] },
    { ...def, command: f.file(f.cli('uvx'), native), args: ['something'] },
    { ...def, command: f.file(f.cli('npx'), native), args: ['-y', 'agy'] },
    { ...preset('claude'), command: f.link(custom, f.cli('claude')) },
    preset('opencode'), preset('muse'),
  ]
  f.file(f.cli('opencode'))
  f.file(f.cli('muse'))
  for (const input of cases) {
    const { info } = await f.scanner.inspect(input, true)
    expect(info.version).toBeUndefined()
    expect(info.versionIssue).toBeTruthy()
  }
  expect(execFile).not.toHaveBeenCalled()
  expect(existsSync(f.marker)).toBe(false)
})

test('버전 명령의 오류, 엉뚱한 버전과 중간 교체를 노출하거나 설치 버전으로 저장하지 않는다', async () => {
  const f = fixture()
  const path = f.file(f.cli('claude'), native)
  const def = preset('claude')
  const outputs = ['node v23.1.2\nSECRET', '1.2.3\n4.5.6', '9.9.9 (Claude Code)\nSECRET',
    'Latest version:\n1.2.3', 'Error: unknown option --version\n1.2.3 (Claude Code)']
  for (const output of outputs) {
    execFile.mockImplementationOnce((_file, _args, _options, done) => {
      done(output.startsWith('9') ? new Error('SECRET') : null, output, '')
      return {}
    })
    const { info } = await f.scanner.inspect(def, true)
    expect(info.version).toBeUndefined()
    expect(info.versionIssue).toBeTruthy()
    expect(JSON.stringify(info)).not.toContain('SECRET')
  }
  execFile.mockImplementationOnce((_file, _args, _options, done) => {
    f.link(f.file(join(f.home, 'replacement')), path)
    done(null, '2.0.8 (Claude Code)', '')
    return {}
  })
  const row = await f.scanner.inspect(def, true)
  expect(row.info.version).toBeUndefined()
  expect(row.info.versionIssue).toContain('바뀌')
  expect(row.installer).toBeUndefined()
  expect(execFile).toHaveBeenCalledTimes(outputs.length + 1)
})
