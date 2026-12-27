import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test, vi } from 'vitest'
import { commandText } from '../shared/agents'
import { createAgentStore, createSessionIndex } from './agents'
import { codexImages } from './codex-images'
import { cliSources } from './limits'
import { SessionManager, type Sdk } from './sessions'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const close of cleanups.splice(0)) await close() })
const script = (name: string, ...args: string[]) => commandText({
  command:process.execPath, args:[fileURLToPath(new URL('./fixtures/' + name, import.meta.url)), ...args],
})

function setup(custom?: { command:string; args:string[] }) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'wwg-launch-')))
  const bin = join(home, 'bin')
  const workspace = join(home, 'project')
  const data = join(home, 'WWG')
  const env: Record<string,string> = { HOME:home, PATH:'.:' + bin, CODEX_HOME:join(home, 'original'), CODEX_THREAD_ID:'outer' }
  const log = join(home, 'calls')
  const wrong = 'echo wrong >> "$HOME/wrong"; exit 1'
  function file(path: string, text: string) {
    mkdirSync(dirname(path), { recursive:true })
    writeFileSync(path, '#!/bin/sh\n' + text + '\n', { mode:0o755 })
    return path
  }
  const record = 'echo "$1|$CODEX_PATH|$CODEX_HOME|$CODEX_SQLITE_HOME|$CODEX_THREAD_ID" >> "$HOME/calls"\n'
  file(join(workspace, 'npx'), wrong)
  file(join(bin, 'npx'), record + 'exec ' + script('fake-acp.mjs', '', 'lifecycle'))
  const body = (dir: string) => file(join(dir, 'codex'), record +
    'if [ "$*" = "login status" ]; then echo "Logged in using ChatGPT" >&2; exit 0; fi\nexec ' + script('fake-image.mjs'))
  const index = createSessionIndex(join(data, 'index.json'))
  if (custom) {
    mkdirSync(data, { recursive:true })
    writeFileSync(join(data, 'agents.json'), JSON.stringify({ agents:[{ id:'custom', name:'Custom', ...custom }] }))
  }
  const agents = createAgentStore(join(data, 'agents.json'), env.PATH, index, { roots:{home, prefixes:[]}, env })
  const manager = new SessionManager({
    sdk:{} as Sdk, agents:agents.sdks, env, emit:vi.fn(),
    readGit:async () => ({ isRepo:false, branch:null, changes:[] }),
  })
  cleanups.push(async () => {
    await manager.closeAll()
    rmSync(home, { recursive:true, force:true })
  })
  const check = async () => (await agents.maintenance.manage('checkSelected', ['codex'], async () => true, manager)).results[0]
  const limits = () => cliSources({ env, cwd:data, query:vi.fn() }).find(s => s.id === 'codex')!.read()
  return { agents, manager, env, home, data, bin, workspace, body, file, wrong, log, check, limits }
}

test('npx만 있을 때 Codex를 설치된 기본 선택지로 올리거나 일괄 활성화하지 않는다', async () => {
  const f = setup({ command:'npx', args:['-y','@agentclientprotocol/codex-acp'] })
  const choices = () => f.agents.choices.map(a => a.id)
  const settings = () => f.agents.settings().filter(a => ['codex','custom'].includes(a.id)).map(a => [a.id, a.installed, a.enabled])
  const enabled = (value:boolean) => [['codex',value,value], ['custom',value,value]]
  expect(settings()).toEqual(enabled(false))
  expect(choices()).toEqual([])
  expect(() => f.agents.setEnabled(['codex','custom'],true)).toThrow('실행 파일')
  f.env.CODEX_PATH = f.body(join(f.home,'선택한 경로'))
  expect(settings()).toEqual(enabled(true))
  expect(choices()).toEqual(['codex','custom'])
  f.env.CODEX_PATH = './bin/codex'
  expect(settings()).toEqual(enabled(false))
  expect(choices()).toEqual([])
  expect(existsSync(f.log)).toBe(false)
})

test.each([true, false])('Codex의 연결, 대화, 한도, 이미지는 같은 본체와 전용 홈을 쓴다 · 경로 지정 %s', async explicit => {
  const f = setup()
  const binary = f.body(explicit ? join(f.home, '선택한 경로') : f.bin)
  if (explicit) {
    f.env.CODEX_PATH = binary
    f.file(join(f.bin, 'codex'), f.wrong)
  }
  const before = { ...f.env }
  const info = (await f.agents.maintenance.inventory(f.manager)).installed.find(row => row.id === 'codex')
  expect(info).toMatchObject({ installation:'installed', path:binary })
  expect(existsSync(f.log)).toBe(false)
  expect(await f.check()).toMatchObject({ state:'connected', auth:'authenticated', modelCount:2 })
  const view = await f.manager.open(f.workspace, null, 'codex')
  await f.manager.send(view.key, '확인')
  await vi.waitFor(() => expect(view.entries.at(-1)).toMatchObject({ kind:'assistant', text:'a/one 확인' }))
  expect(await f.limits()).toMatchObject({ plan:'fixture', windows:[{ leftPercent:80 }] })
  expect(await codexImages(f.env, f.data).check()).toMatchObject({ ready:true })
  expect(existsSync(join(f.home, 'wrong'))).toBe(false)
  const calls = readFileSync(f.log, 'utf8').trim().split('\n').map(line => line.split('|'))
  expect(calls.map(row => row[0])).toEqual(['login','-y','-y','app-server','app-server'])
  const profile = calls[0][2]
  expect(profile.startsWith(join(f.data, 'codex-home') + '/')).toBe(true)
  for (const [method, selected, home, sqlite, parent] of calls) {
    if (method === '-y') expect(selected).toBe(binary)
    expect([home,sqlite,parent]).toEqual([profile,profile,''])
  }
  expect(f.env).toEqual(before)
})

test('한도 조회 중 잘못된 행과 이전 응답, 중복 초기화가 섞여도 한 번만 요청한다', async () => {
  const f = setup()
  f.body(f.bin)
  f.env.USER = 'wwg-test-init-noise'
  expect(await f.limits()).toMatchObject({ plan:'fixture', windows:[{ leftPercent:80 }] })
  const home = readFileSync(f.log, 'utf8').split('|')[2]
  const sent = readFileSync(join(home, 'methods'), 'utf8').trim().split('\n').map(line => JSON.parse(line).method)
  expect(sent).toEqual(['initialize', 'initialized', 'account/rateLimits/read'])
})

test('줄바꿈 없는 대용량 응답을 기다리거나 계속 누적하지 않는다', async () => {
  const f = setup()
  f.body(f.bin)
  f.env.USER = 'wwg-test-rate-big'
  await expect(f.limits()).rejects.toThrow('너무 큽니다')
})

test.each(['init-fail', 'init-null', 'rate-fail'])('Codex 한도 응답의 초기화와 조회 실패를 구분하고 계정 정보를 노출하지 않는다 · %s', async mode => {
  const f = setup()
  f.body(f.bin)
  f.env.USER = 'wwg-test-' + mode
  const error = await f.limits().then(() => '', err => String(err))
  expect(error).not.toBe('')
  expect(error).not.toContain('secret-test')
  if (mode !== 'init-null') expect(error).toMatch(/네트워크|서비스/)
})

test.each(['missing', 'relative', 'runner', 'adapter'])('잘못된 CODEX_PATH를 무시하고 다른 사본이나 어댑터를 실행하지 않는다 · %s', async kind => {
  const f = setup()
  f.file(join(f.bin, 'codex'), f.wrong)
  const path = join(f.home, 'codex')
  if (kind === 'runner') symlinkSync(join(f.bin, 'npx'), path)
  if (kind === 'adapter') symlinkSync(f.file(join(f.bin, 'codex-acp'), f.wrong), path)
  f.env.CODEX_PATH = kind === 'relative' ? './bin/codex' : path
  expect(await f.check()).toMatchObject({ state:'failed', auth:'unknown' })
  await expect(f.manager.cliModels('codex', false)).rejects.toThrow('Codex')
  await expect(f.limits()).rejects.toThrow('Codex')
  expect((await codexImages(f.env, f.data).check()).ready).toBe(false)
  expect(existsSync(f.log) || existsSync(join(f.home, 'wrong'))).toBe(false)
})

test.each([
  { command:'npx', args:['-y', '@agentclientprotocol/codex-acp@latest'] },
  { command:'personal', args:['--yes', '@zed-industries/codex-acp'] },
  { command:'npm', args:['exec', '--package=@agentclientprotocol/codex-acp', '--', 'codex-acp'] },
])('사용자 등록 어댑터도 지정한 본체와 격리된 홈을 쓰고 본체 변경 시 다시 확인한다 · $command', async custom => {
  const f = setup(custom)
  if (custom.command !== 'npx') symlinkSync(join(f.bin, 'npx'), join(f.bin, custom.command))
  const binary = f.body(f.bin)
  const check = async () => (await f.agents.maintenance.manage('checkSelected', ['custom'], async () => true, f.manager)).results[0]
  expect((await check()).state).toBe('connected')
  const [, selected, home, sqlite, parent] = readFileSync(f.log, 'utf8').trim().split('|')
  expect(selected).toBe(binary)
  expect(home).toContain('/WWG/codex-home/')
  expect(sqlite).toBe(home)
  expect(parent).toBe('')
  f.env.CODEX_PATH = join(f.home, 'missing')
  const inventory = await f.agents.maintenance.inventory(f.manager)
  expect(inventory.installed.find(i => i.id === 'custom')?.connection).toBeUndefined()
  expect((await check()).state).toBe('failed')
  expect(readFileSync(f.log, 'utf8').trim().split('\n')).toHaveLength(1)
})

test.each(['origin','private','profile','symlink'])('직접 등록한 Codex의 프로필 변경도 로그인 명령 없이 감지한다 · %s', async kind => {
  const f = setup(kind === 'symlink' ? { command:'personal', args:['acp'] } :
    { command:'npx', args:['-y','@agentclientprotocol/codex-acp'] })
  if (kind === 'symlink') {
    const body = f.file(join(f.home,'installation','codex'), [
      'echo "$1|$CODEX_PATH|$CODEX_HOME" >> "$HOME/calls"',
      'exec ' + script('fake-acp.mjs', '', 'lifecycle'),
    ].join('\n'))
    symlinkSync(body,join(f.bin,'personal'))
  } else f.body(f.bin)
  const check = () => f.agents.maintenance.manage('checkSelected',['custom'], async () => true, f.manager)
  const connection = async () => (await f.agents.maintenance.inventory(f.manager)).installed.find(i => i.id === 'custom')?.connection
  expect(await connection()).toBeUndefined()
  expect(existsSync(join(f.data,'codex-home'))).toBe(false)
  expect((await check()).results[0]).toMatchObject({ state:'connected', auth:'unknown' })
  expect((await connection())?.state).toBe('connected')
  const [arg,,home] = readFileSync(f.log,'utf8').trim().split('|')
  expect(arg).toBe(kind === 'symlink' ? 'acp' : '-y')
  if (kind === 'profile') f.env.CODEX_HOME = join(f.home,'other-profile')
  else {
    const target = kind === 'private' ? home : f.env.CODEX_HOME
    mkdirSync(target,{ recursive:true })
    writeFileSync(join(target,'auth.json'), '{"refresh_token":"private-marker"}')
  }
  expect(await connection()).toBeUndefined()
  expect(JSON.stringify(f.agents.maintenance.activity(f.manager))).not.toContain('private-marker')
  expect(readFileSync(f.log,'utf8').trim().split('\n')).toHaveLength(1)
})

test.each(['codex', 'lib/node_modules/@openai/codex/bin/codex.js'])('지정한 경로가 Codex 본체의 별칭이면 그 경로의 인증과 전용 홈을 확인한다 · %s', async executable => {
  const f = setup()
  const body = f.file(join(f.home,'설치',executable), [
    'echo "$1|$CODEX_HOME|$CODEX_SQLITE_HOME" >> "$HOME/calls"',
    'echo "Logged in using ChatGPT" >&2',
  ].join('\n'))
  f.env.CODEX_PATH = join(f.bin, 'personal-codex')
  symlinkSync(body, f.env.CODEX_PATH)
  expect(await f.check()).toMatchObject({ state:'connected', auth:'authenticated' })
  const calls = readFileSync(f.log,'utf8').trim().split('\n').map(c => c.split('|'))
  expect(calls[0][0]).toBe('login')
  expect(calls[0][1]).toContain('/WWG/codex-home/')
  expect(calls[0][1]).toBe(calls[0][2])
  expect(calls[1].slice(1,3)).toEqual([f.env.CODEX_PATH,calls[0][1]])
})

test.each(['codex', 'lib/node_modules/@openai/codex/bin/codex.js'])('사용자 명령이 본체의 심볼릭 링크여도 대화와 부모 스레드를 격리한다 · %s', async executable => {
  const f = setup({ command:'personal',args:['acp'] })
  const body = f.file(join(f.home,'설치',executable), [
    'echo "$CODEX_HOME|$CODEX_SQLITE_HOME|$CODEX_THREAD_ID" >> "$HOME/calls"',
    'exec ' + script('fake-acp.mjs', '', 'lifecycle'),
  ].join('\n'))
  symlinkSync(body,join(f.bin,'personal'))
  const view = await f.manager.open(f.workspace,null,'custom')
  await f.manager.send(view.key,'개인 대화')
  await vi.waitFor(() => expect(view.entries.at(-1)).toMatchObject({ kind:'assistant',text:'a/one 개인 대화' }))
  const [home,sqlite,source] = readFileSync(f.log,'utf8').trim().split('|')
  expect(home).toContain('/WWG/codex-home/')
  expect([sqlite,source]).toEqual([home,''])
  expect(f.env.CODEX_THREAD_ID).toBe('outer')
})

test.each(['npm-cli.js','pnpm','bunx','uv','node'])('본체 대신 %s 실행기가 지정되면 연결이나 한도 조회에서 실행하지 않는다', async runtime => {
  const f = setup()
  const runner = f.file(join(f.home,'tools',runtime),f.wrong)
  f.env.CODEX_PATH = join(f.bin,'codex')
  symlinkSync(runner, f.env.CODEX_PATH)
  const inventory = await f.agents.maintenance.inventory(f.manager)
  expect(inventory.installed.find(i => i.id === 'codex')).toMatchObject({ installation:'runner', path:null })
  expect((await f.check()).state).toBe('failed')
  await expect(f.limits()).rejects.toThrow('Codex')
  expect((await codexImages(f.env,f.data).check()).ready).toBe(false)
  expect(existsSync(f.log) || existsSync(join(f.home,'wrong'))).toBe(false)
})

test('상위 폴더 이름만 codex-acp인 본체를 어댑터로 분류하지 않는다', async () => {
  const f = setup()
  f.env.CODEX_PATH = f.body(join(f.home, 'codex-acp', 'custom'))
  expect(await f.check()).toMatchObject({ state:'connected', auth:'authenticated' })
})

test('Muse 런처를 CODEX_PATH로 지정해도 Codex 본체나 관리 대상으로 표시하지 않는다', async () => {
  const f = setup()
  f.env.CODEX_PATH = f.file(join(f.bin, 'muse'), f.wrong + '\n# MUSE_LAUNCHER_INSTALL:-0 update_binary "$dir" muse-stable')
  writeFileSync(join(f.bin, '.muse-version'), '1.2.3')
  f.file(join(f.bin, 'muse-bin-1.2.3'), f.wrong)
  const inventory = await f.agents.maintenance.inventory(f.manager)
  expect(inventory.installed.find(i => i.id === 'codex')).toMatchObject({ installation:'runner', path:null })
  expect(inventory.providers.find(i => i.catalogId === 'codex')?.path).toBeNull()
  expect((await f.check()).state).toBe('failed')
  expect(existsSync(join(f.home, 'wrong'))).toBe(false)
})

test('프리셋 명령이 공용 실행기를 가리키면 연결·대화·한도에 본체 인자를 전달하지 않는다', async () => {
  const f = setup()
  for (const name of ['muse','claude','dsh']) symlinkSync(join(f.bin,'npx'),join(f.bin,name))
  const inventory = await f.agents.maintenance.inventory(f.manager)
  const checked = await f.agents.maintenance.manage('checkSelected',['muse','deepseek'],async () => true,f.manager)
  expect(checked.results.map(r => r.state)).toEqual(['skipped','skipped'])
  for (const id of ['muse','deepseek','claude']) {
    expect(inventory.installed.find(item => item.id === id)).toMatchObject({
      installation:'runner', runner:'npx', update:false, uninstall:false,
    })
    expect(f.agents.settings().find(item => item.id === id)?.installed).toBe(false)
  }
  expect(inventory.providers.find(row => row.catalogId === 'muse')?.path).toBeNull()
  expect(f.agents.claudePath()).toBeUndefined()
  await expect(f.manager.cliModels('muse',true)).rejects.toThrow()
  const limit = cliSources({ env:f.env, cwd:f.data, query:vi.fn() }).find(s => s.id === 'muse')!
  await expect(limit.read()).rejects.toThrow()
  expect(existsSync(f.log)).toBe(false)
})

test('Muse 별칭으로 연결한 실제 대화와 한도 조회는 관리 화면에서 검증한 런처 폴더의 본체를 쓴다', async () => {
  const f = setup()
  const root = join(f.home, '실제 설치', 'bin')
  const launcher = f.file(join(root,'muse'), [
    '# MUSE_LAUNCHER_INSTALL:-0 update_binary "$dir" muse-stable',
    'dir=${0%/*}', 'read version < "$dir/.muse-version"', 'exec "$dir/muse-bin-$version" "$@"',
  ].join('\n'))
  const alias = join(f.bin,'muse')
  symlinkSync(launcher, alias)
  writeFileSync(join(root,'.muse-version'), '1.2.3\n')
  writeFileSync(join(f.bin,'.muse-version'), '9.9.9\n')
  f.file(join(f.bin,'muse-bin-9.9.9'),f.wrong)
  f.file(join(root,'muse-bin-1.2.3'), [
    'echo "$1" >> "$HOME/calls"',
    'if [ "$1" = usage ]; then echo \'{"allowance":null}\'; exit 0; fi',
    'exec ' + script('fake-acp.mjs', '', 'lifecycle'),
  ].join('\n'))
  const inventory = await f.agents.maintenance.inventory(f.manager)
  expect(inventory.installed.find(row => row.id === 'muse')).toMatchObject({ path:alias, installation:'installed', version:'1.2.3', update:false })
  const checked = await f.agents.maintenance.manage('checkSelected',['muse'],async () => true,f.manager)
  expect(checked.results[0]).toMatchObject({ state:'connected', modelCount:2 })
  const view = await f.manager.open(f.workspace,null,'muse')
  await f.manager.send(view.key,'확인')
  await vi.waitFor(() => expect(view.entries.at(-1)).toMatchObject({ kind:'assistant', text:'a/one 확인' }))
  const limits = cliSources({ env:f.env, cwd:f.data, query:vi.fn() }).find(s => s.id === 'muse')!
  expect(await limits.read()).toMatchObject({ note:'구독 한도가 없습니다.' })
  expect(readFileSync(f.log,'utf8').trim().split('\n')).toEqual(['acp','acp','usage'])
  expect(existsSync(join(f.home,'wrong'))).toBe(false)
})

test('일회성 한도 명령은 표준 입력 종료를 기다리는 CLI에도 빈 입력을 즉시 보낸다', async () => {
  const f = setup()
  const program = 'const t=setTimeout(()=>process.exit(77),900); process.stdin.on("end",()=>{ clearTimeout(t); console.log(JSON.stringify({allowance:null})) }); process.stdin.resume()'
  f.file(join(f.bin,'muse'), 'exec ' + commandText({command:process.execPath,args:['-e',program]}))
  const source = cliSources({ env:f.env, cwd:f.data, query:vi.fn() }).find(s => s.id === 'muse')!
  await expect(source.read()).resolves.toMatchObject({ note:'구독 한도가 없습니다.' })
})

test('Muse 런처가 고장 나면 세션과 한도 조회에서 자동 설치를 유발하지 않는다', async () => {
  const f = setup()
  const launcher = f.file(join(f.home, '.local/bin/muse'), f.wrong + '\n# MUSE_LAUNCHER_INSTALL:-0 update_binary "$dir" muse-stable')
  symlinkSync(launcher, join(f.bin, 'muse'))
  await expect(f.manager.cliModels('muse', true)).rejects.toThrow('Muse')
  const limits = cliSources({ env:f.env, cwd:f.data, query:vi.fn() }).find(s => s.id === 'muse')!
  await expect(limits.read()).rejects.toThrow()
  expect(existsSync(join(f.home, 'wrong'))).toBe(false)
})
