import { realpathSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { createAgentStore, createSessionIndex } from './agents'
import { CliScanner } from './cli-inventory'
import { compareVersion, install, type InstallCommand, runInstaller, UpdateError, verifyVersions } from './cli-installer'
import { SessionManager, type Sdk } from './sessions'

const folders: string[] = []
afterEach(() => { for (const path of folders.splice(0)) rmSync(path,{recursive:true,force:true}) })

function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(),'wwg-cli-check-')))
  folders.push(home)
  const brew = join(home,'brew')
  const local = join(home,'.local')
  const npmPrefix = join(home,'.npm-global')
  const path = [local,brew,npmPrefix].map(p => join(p,'bin')).join(delimiter)
  const roots = { home, prefixes:[brew] }
  function file(path: string, text='#!/bin/sh\nexit 77\n') {
    mkdirSync(dirname(path),{ recursive:true })
    writeFileSync(path, text,{mode:0o755})
    return path
  }
  function link(src:string,dst:string) {
    mkdirSync(dirname(dst),{recursive:true})
    if (existsSync(dst)) unlinkSync(dst)
    symlinkSync(src,dst)
    return dst
  }
  const cli = (name:string) => join(local,'bin',name)
  const npm = link(file(join(brew,'lib/node_modules/npm/bin/npm-cli.js')),join(brew,'bin/npm'))
  const brewBin = file(join(brew,'bin/brew'))
  const dshDir = join(npmPrefix,'lib/node_modules/@deepseek-ai/dsh')
  const manifest = (version:string) => file(join(dshDir,'package.json'),JSON.stringify({name:'@deepseek-ai/dsh',version,bin:{dsh:'lib/bin.js'}}))
  manifest('0.3.0-rc.2')
  const dsh = link(file(join(dshDir,'lib/bin.js')),join(npmPrefix,'bin/dsh'))
  const formula = (name:string,target:string,v:string) => link(file(join(brew,'Cellar',target,v,'bin',name)),join(brew,'bin',name))
  const opencode = formula('opencode','opencode-v2','2.5.1')
  const cfg = join(home,'agents.json')
  const index = createSessionIndex(join(home,'sessions.json'))
  const run = vi.fn(async (_cmd: InstallCommand) => '')
  const ask = vi.fn(async (_msg:string,_yes:string) => true)
  const trash = vi.fn(async (path:string)=>unlinkSync(path))
  const reveal = vi.fn((_path:string)=>{})
  const externalBusy = vi.fn((_id:string)=>false)
  const deactivate = vi.fn((_id:string)=>{})
  const env: NodeJS.ProcessEnv = { HOME: home, PATH: path }
  const store = () => createAgentStore(cfg,path,index,{roots,run,trash,reveal,externalBusy,deactivate,env})
  const manager = { busyAgent: vi.fn((_id:string)=>false), agentChanged:vi.fn(), invalidateModels:vi.fn(), cliModels: vi.fn(async (_id:string, _force:boolean) => []) }
  const agents = store()
  const ctl = agents.maintenance
  const manage = (op:unknown,id?:unknown) => ctl.manage(op,id,ask,manager)
  return {home,roots,path,env,run,trash,reveal,externalBusy,deactivate,ask,store,manager,agents,ctl,manage,cli,file,link,formula,manifest,brew,local,npmPrefix,npm,brewBin,dshDir,dsh,opencode,cfg}
}

test('Finder 실행 시 Claude 기본 설치 위치를 찾고 PATH 우선순위와 새 버전을 반영한다', async () => {
  const f = fixture()
  const index = createSessionIndex(join(f.home, 'index.json'))
  const agent = createAgentStore(f.cfg, '/usr/bin', index, { roots: f.roots })
  const install = (v: string) => f.link(f.file(join(f.local, 'share/claude/versions', v)), f.cli('claude'))
  const cli = install('2.1.345')
  expect(agent.claudePath()).toBe(cli)
  expect(agent.settings().find(a => a.id === 'claude')).toMatchObject({ installed: true, enabled: false })
  const row = async () => (await agent.maintenance.inventory(f.manager)).installed.find(i => i.id === 'claude')
  expect(await row()).toMatchObject({ path: cli, version: '2.1.345', update: true, updateCommand: cli + ' update', uninstall: false })
  install('2.1.346')
  expect(await row()).toMatchObject({ path: cli, version: '2.1.346' })
  const first = f.file(join(f.home, 'custom bin/claude'))
  const priority = createAgentStore(f.cfg, dirname(first), index, { roots: f.roots })
  expect(priority.claudePath()).toBe(first)
  unlinkSync(first)
  expect(priority.claudePath()).toBe(cli)
  unlinkSync(cli)
  expect(priority.claudePath()).toBeUndefined()
})

test('탐색은 명령을 실행하지 않고 설치 경로, 공식 인자와 직접 입력 필요 여부를 구분한다', async () => {
  const f=fixture()
  const marker=join(f.home,'executed')
  f.file(f.cli('gemini'),'#!/bin/sh\ntouch "'+marker+'"\n')
  f.file(f.cli('my-acp'))
  f.file(f.cli('other'))
  f.file(f.cli('claude-code-acp'))
  f.file(f.cli('copilot'))
  f.file(f.cli('kiro-cli'))
  f.file(f.cli('kimi'))
  chmodSync(f.cli('kimi'),0o644)
  f.link(f.cli('my-acp'),f.cli('alias-acp'))
  const { installed,candidates }=await f.ctl.inventory(f.manager)
  expect(installed.find(i=>i.id==='deepseek')).toMatchObject({source:'npm',package:'@deepseek-ai/dsh',version:'0.3.0-rc.2',uninstall:true})
  expect(installed.find(i=>i.id==='opencode')).toMatchObject({source:'Homebrew',package:'opencode-v2',version:'2.5.1',uninstall:true})
  expect(candidates.find(c=>c.name==='Gemini CLI')).toMatchObject({command:f.cli('gemini'),args:['--acp']})
  expect(candidates.find(c=>c.name==='GitHub Copilot')?.args).toEqual(['--acp','--stdio'])
  expect(candidates.find(c=>c.name==='Kiro CLI')?.args).toEqual(['acp'])
  expect(candidates.filter(c=>c.manual)).toHaveLength(2)
  expect(candidates.some(c=>/other|kimi/i.test(c.command))).toBe(false)
  expect(candidates.find(c=>c.command===f.cli('claude-code-acp'))?.manual).toBe(true)
  expect((await f.ctl.inventory(f.manager,'other')).candidates.find(c=>c.manual&&c.name==='other')?.path).toBe(f.cli('other'))
  await expect(f.ctl.inventory(f.manager,'gemini\n')).rejects.toThrow()
  expect(f.run).not.toHaveBeenCalled()
  expect(existsSync(marker)).toBe(false)
})

test('검색, 숨김 항목과 사용자가 덮어쓴 명령에는 직접 버전 조회를 요청하지 않는다', async () => {
  const f = fixture()
  const command = f.file(f.cli('agy'))
  f.file(f.cfg, JSON.stringify({ agents: [{ id: 'antigravity', name: 'Custom', command, args: ['acp'] }], hidden: ['opencode'] }))
  const { maintenance } = f.store()
  const spy = vi.spyOn(CliScanner.prototype, 'inspect')
  try {
    await maintenance.inventory(f.manager)
    const probed = () => spy.mock.calls.filter(([, probe]) => probe === true).map(([def]) => def.id)
    expect(probed()).toContain('claude')
    expect(probed()).not.toContain('antigravity')
    expect(probed()).not.toContain('opencode')
    spy.mockClear()
    await maintenance.inventory(f.manager, 'agy')
    await maintenance.inventory(f.manager, '')
    await maintenance.manage('checkSelected', ['antigravity'], f.ask, f.manager)
    expect(probed()).toEqual([])
  } finally { spy.mockRestore() }
})

test('기본 CLI는 목록에서만 제거하고 재실행과 복구가 가능하다',async () => {
  const f=fixture()
  f.ask.mockResolvedValueOnce(false)
  expect((await f.manage('hide','deepseek')).results[0].state).toBe('canceled')
  expect(f.agents.choices.some(c=>c.id==='deepseek')).toBe(true)
  expect((await f.manage('hide','deepseek')).results[0].state).toBe('removed')
  expect(f.store().settings().some(c=>c.id==='deepseek')).toBe(false)
  expect(f.deactivate).toHaveBeenCalledWith('deepseek')
  expect(f.agents.sdks.deepseek).toBeUndefined()
  expect(existsSync(f.dsh)).toBe(true)
  expect((await f.ctl.inventory(f.manager)).candidates.find(c=>c.registered==='deepseek')).toMatchObject({hidden:true})
  await expect(f.manage('update','deepseek')).rejects.toThrow()
  await f.manage('restore','deepseek')
  expect(f.store().choices.some(c=>c.id==='deepseek')).toBe(true)
  expect(f.run).not.toHaveBeenCalled()
})

test('업데이트 대상은 메인에서만 결정하며 경로와 추가 인자를 받을 수 없다',async () => {
  const f=fixture()
  for(const [op,id] of [['run','deepseek'],['update','../dsh'],['uninstall',{command:'/bin/sh'}],['updateAll','deepseek'],['hide','none'],['update','-v']]) {
    await expect(f.manage(op,id)).rejects.toThrow('잘못된 요청')
  }
  f.file(join(f.dshDir,'package.json'), JSON.stringify({name:'third-party',version:'1.0.0',bin:{dsh:'lib/bin.js'}}))
  f.link(f.file(join(f.brew,'Cellar','other','1.0.0','bin/opencode')),f.opencode)
  await f.manage('updateAll')
  expect(f.ask).not.toHaveBeenCalled()
  expect(f.run).not.toHaveBeenCalled()
})

test('선택 관리는 숨긴 항목, 중복 ID, 잘못된 묶음을 작업 시작 전에 거절한다', async () => {
  const f = fixture()
  await f.manage('hide', 'opencode')
  f.ask.mockClear()
  for (const action of ['checkSelected', 'updateSelected']) {
    for (const ids of [undefined, [], 'deepseek', ['deepseek', 'opencode'], ['deepseek', 'deepseek'], ['deepseek', 42], ['deepseek', '../dsh']]) {
      await expect(f.manage(action, ids)).rejects.toThrow('잘못된 요청')
    }
  }
  for (const action of ['uninstall', 'trash', 'hide', 'updateAll']) {
    await expect(f.manage(action, ['deepseek'])).rejects.toThrow('잘못된 요청')
  }
  expect(f.ask).not.toHaveBeenCalled()
  expect(f.manager.cliModels).not.toHaveBeenCalled()
  expect(f.run).not.toHaveBeenCalled()
  expect(f.ctl.running).toBe(false)
})

test('선택 업데이트는 고른 설치본만 한 번 확인하고 사용 중인 항목을 건너뛴다', async () => {
  const f = fixture()
  f.formula('omp','omp','19.6.0')
  f.manager.busyAgent.mockImplementation(id => id === 'omp')
  f.run.mockResolvedValue('"0.3.0-rc.2"')
  const report = await f.manage('updateSelected', ['deepseek', 'omp'])
  expect(report.total).toBe(2)
  expect(report.results).toMatchObject([{id: 'omp', state: 'skipped'}, {id: 'deepseek', state: 'current'}])
  expect(f.ask).toHaveBeenCalledTimes(1)
  expect(f.ask.mock.calls[0][0]).not.toMatch(/OpenCode|Oh My Pi/)
  expect(f.run.mock.calls.map(([cmd]) => cmd.file)).toEqual([f.npm])
})

test('연결 확인은 선택 순서와 진행 상태를 지키며 오류와 로그인, 바쁜 항목을 구별한다', async () => {
  const f = fixture()
  for (const command of ['npx', 'omp', 'muse']) f.file(f.cli(command))
  f.manager.cliModels.mockImplementation(async (id, force) => {
    expect(force).toBe(true)
    expect(f.ctl.activity()).toMatchObject({action: 'checkSelected', currentId: id, total: 5})
    if (id === 'deepseek') {
      f.manager.busyAgent.mockImplementation(key => key === 'omp')
      throw new Error('API_KEY=not-a-real-secret')
    }
    if (id === 'codex') throw new Error('로그인이 필요합니다')
    return []
  })
  const report = await f.manage('checkSelected', ['deepseek', 'codex', 'omp', 'hermes', 'muse'])
  expect(f.manager.cliModels.mock.calls).toEqual([['deepseek', true], ['codex', true], ['muse', true]])
  expect(report.results).toMatchObject([
    {id:'deepseek', state:'failed', message:'API_KEY=••••'},
    {id:'codex', state:'login', login:'codex login'},
    {id:'omp', state:'skipped', message:expect.stringContaining('작업')},
    {id:'hermes', state:'skipped', message:expect.stringContaining('실행 파일')},
    {id:'muse', state:'connected'},
  ])
  expect(report.currentId).toBeUndefined()
  expect(f.ctl.running).toBe(false)
  expect(f.run).not.toHaveBeenCalled()
})

test('모델을 확인하기 전에 Muse 런처가 가리키는 본체가 없으면 건너뛴다', async () => {
  const f = fixture()
  f.file(f.cli('muse'), 'MUSE_LAUNCHER_INSTALL:-0\nupdate_binary "$dir"\nmuse-stable')
  f.file(f.cli('.muse-version'), '1.0.0')
  expect((await f.ctl.inventory(f.manager)).installed.find(row => row.id === 'muse')?.installation).toBe('missing')
  expect((await f.manage('checkSelected', ['muse'])).results[0].state).toBe('skipped')
  expect(f.manager.cliModels).not.toHaveBeenCalled()
})

test('SDK의 불완전한 모델 정보와 ACP 프로세스의 로그인 오류를 실제 세션 경로에서 구별한다', async () => {
  const f = fixture()
  f.file(f.cli('claude'), '#!/bin/sh\necho \'{"loggedIn":true}\'\n')
  f.file(f.cli('agy'), '#!/bin/sh\necho "Access token expired · secret-test" >&2\nexit 1\n')
  const models = vi.fn().mockResolvedValueOnce([{}]).mockResolvedValueOnce([{ value: 27, displayName: null }])
    .mockResolvedValueOnce([{ error: 'unauthorized' }]).mockResolvedValueOnce([])
  const manager = new SessionManager({
    sdk: { query: () => ({ supportedModels: models, close: vi.fn() }) } as unknown as Sdk,
    get agents() { return f.agents.sdks }, env: { HOME: f.home, PATH: f.path }, emit: vi.fn(),
    readGit: async () => ({ isRepo: false, branch: null, changes: [] }),
  })
  try {
    const check = async (id: string) => (await f.ctl.manage('checkSelected', [id], f.ask, manager)).results[0]
    for (let i = 0; i < 3; i++) {
      const report = await check('claude')
      expect(report).toMatchObject({ state: 'failed', auth: 'authenticated' })
      expect(report.modelCount).toBeUndefined()
    }
    expect(await check('claude')).toMatchObject({ state: 'connected', auth: 'authenticated', modelCount: 0 })
    const report = await check('antigravity')
    expect(report).toMatchObject({ state: 'login', auth: 'login' })
    expect(JSON.stringify(report)).not.toContain('secret-test')
  } finally { await manager.closeAll() }
})

test('마지막 연결 확인은 하네스별로 보존하고 실행 파일이나 버전이 바뀌면 해당 결과만 버린다', async () => {
  const f = fixture()
  const list = async () => (await f.ctl.inventory(f.manager)).installed
  const check = async (id: string) => (await list()).find(row => row.id === id)?.connection
  expect((await list()).some(row => row.connection)).toBe(false)
  expect(f.manager.cliModels).not.toHaveBeenCalled()
  await f.manage('checkSelected',['deepseek'])
  const before = await check('deepseek')
  expect(before).toMatchObject({ state:'connected', modelCount:0, checkedAt:expect.any(Number) })
  f.manager.cliModels.mockRejectedValueOnce(new Error('로그인이 필요합니다'))
  await f.manage('checkSelected',['opencode'])
  const login = await check('opencode')
  expect(login).toMatchObject({state:'login',login:'opencode auth login'})
  f.agents.setEnabled('deepseek',false)
  expect(await check('deepseek')).toEqual(before)
  expect((await f.store().maintenance.inventory(f.manager)).installed.some(row => row.connection)).toBe(false)
  expect(readFileSync(f.cfg,'utf8')).not.toContain('checkedAt')
  f.manifest('0.4.0')
  expect(await check('deepseek')).toBeUndefined()
  expect(await check('opencode')).toEqual(login)
  f.formula('opencode','opencode-v2','2.5.2')
  expect(await check('opencode')).toBeUndefined()
  expect(f.manager.cliModels).toHaveBeenCalledTimes(2)
  expect(f.run).not.toHaveBeenCalled()
})

test('Codex 실행기와 본체를 따로 추적하고 숨긴 항목의 이전 오류는 다시 표시하지 않는다', async () => {
  const f = fixture()
  const runner = f.file(f.cli('npx'))
  const row = async () => (await f.ctl.inventory(f.manager)).installed.find(info => info.id === 'codex')
  f.manager.cliModels.mockRejectedValueOnce(new Error('API_KEY=not-a-real-secret'))
  await f.manage('checkSelected',['codex'])
  expect(await row()).toMatchObject({path:null,connection:{state:'failed',message:'API_KEY=••••'}})
  f.file(f.cli('codex'))
  expect((await row())?.connection).toBeUndefined()
  await f.manage('checkSelected',['codex'])
  unlinkSync(runner)
  expect((await row())?.connection).toBeUndefined()
  f.file(runner)
  await f.manage('checkSelected',['codex'])
  expect((await row())?.connection?.state).toBe('connected')
  await f.manage('hide','codex')
  await f.manage('restore','codex')
  expect((await row())?.connection).toBeUndefined()
})

test('Claude는 선택된 실행 경로와 셸 프로필에서만 인증을 확인하고 관리 결과에 계정 정보를 남기지 않는다', async () => {
  const f = fixture()
  f.env.CLAUDE_CONFIG_DIR = join(f.home, 'login profile')
  f.file(f.cli('claude'), `#!/bin/sh
    [ "$*" = "auth status" ] || exit 2
    [ "$CLAUDE_CONFIG_DIR" = "$HOME/login profile" ] || exit 3
    echo checked >> "$HOME/checked"
    echo '{"loggedIn":false,"email":"account@example.test","token":"secret-test"}'
    exit 1
  `)
  f.file(join(f.brew, 'bin/claude'), '#!/bin/sh\necho wrong >> "$HOME/checked"\n')
  const checked = join(f.home, 'checked')
  await f.ctl.inventory(f.manager)
  expect(existsSync(checked)).toBe(false)
  const report = await f.manage('checkSelected', ['claude'])
  const snapshot = await f.ctl.inventory(f.manager)
  expect(snapshot.installed.find(row => row.id === 'claude')?.connection).toMatchObject({
    auth: 'login', state: 'login', modelCount: 0, login: 'claude',
  })
  expect(JSON.stringify([report, snapshot])).not.toMatch(/account@example|secret-test/)
  expect(readFileSync(checked, 'utf8')).toBe('checked\n')
  expect(f.manager.invalidateModels).toHaveBeenCalledWith('claude:login')
  f.env.CLAUDE_CONFIG_DIR = join(f.home, 'other profile')
  const fresh = await f.ctl.inventory(f.manager)
  expect(fresh.installed.find(row => row.id === 'claude')?.connection).toBeUndefined()
  expect(fresh.activity.results).toEqual([])
  expect(f.run).not.toHaveBeenCalled()
})

test('Codex 인증에는 실행기 대신 지정한 본체와 WWG 전용 홈을 쓰고 인증 파일이 바뀌면 이전 결과를 지운다', async () => {
  const f = fixture()
  f.env.CODEX_HOME = join(f.home, 'original')
  const auth = f.file(join(f.env.CODEX_HOME, 'auth.json'), 'fixture')
  f.file(f.cli('npx'), '#!/bin/sh\necho runner >> "$HOME/wrong"\n')
  f.file(f.cli('codex'), '#!/bin/sh\necho other >> "$HOME/wrong"\n')
  f.env.CODEX_PATH = f.file(join(f.home, 'active/bin/codex'), `#!/bin/sh
    [ "$*" = "login status" ] || exit 2
    [ "$CODEX_HOME" = "$CODEX_SQLITE_HOME" ] || exit 3
    [ -L "$CODEX_HOME/auth.json" ] || exit 4
    echo "$CODEX_HOME" >> "$HOME/checked"
    echo "Logged in using ChatGPT" >&2
  `)
  const check = async () => (await f.ctl.inventory(f.manager)).installed.find(row => row.id === 'codex')?.connection
  expect(await check()).toBeUndefined()
  expect(existsSync(join(f.home, 'codex-home'))).toBe(false)
  await f.manage('checkSelected', ['codex'])
  const row = (await f.ctl.inventory(f.manager)).installed.find(item => item.id === 'codex')
  expect(row?.path).toBe(f.env.CODEX_PATH)
  f.file(f.cli('codex'), 'inactive copy')
  expect(await check()).toMatchObject({ state: 'connected', auth: 'authenticated', modelCount: 0 })
  expect(readFileSync(join(f.home, 'checked'), 'utf8')).toMatch(/\/codex-home\/[a-f0-9]{16}\n$/)
  expect(existsSync(join(f.home, 'wrong'))).toBe(false)
  expect(f.env.CODEX_HOME).toBe(join(f.home, 'original'))
  unlinkSync(auth)
  expect(await check()).toBeUndefined()
  expect(f.manager.cliModels).toHaveBeenCalledTimes(1)
})

test('Codex 전용 홈의 인증 파일 생성, 삭제와 링크 교체 모두 이전 인증 결과를 무효화한다', async () => {
  const f = fixture()
  f.file(f.cli('npx'))
  f.file(f.cli('codex'), `#!/bin/sh
    echo "$CODEX_HOME" > "$HOME/checked"
    if [ -f "$CODEX_HOME/auth.json" ]; then echo "Logged in using ChatGPT"; exit 0; fi
    echo "Not logged in" >&2
    exit 1
  `)
  const check = () => f.manage('checkSelected', ['codex'])
  const cached = async () => (await f.ctl.inventory(f.manager)).installed.find(row => row.id === 'codex')?.connection
  await check()
  expect(await cached()).toMatchObject({ auth: 'login' })
  const file = join(readFileSync(join(f.home, 'checked'), 'utf8').trim(), 'auth.json')
  f.file(file, 'private-fixture')
  expect(await cached()).toBeUndefined()
  await check()
  expect(await cached()).toMatchObject({ auth: 'authenticated' })
  unlinkSync(file)
  expect(await cached()).toBeUndefined()
  const original = f.file(join(f.home, '.codex/auth.json'), 'original-fixture')
  await check()
  expect(await cached()).toMatchObject({ auth: 'authenticated' })
  expect(realpathSync(file)).toBe(original)
  unlinkSync(file)
  f.file(file, 'different-fixture')
  expect(await cached()).toBeUndefined()
  expect(f.ctl.activity().results).toEqual([])
  expect(readFileSync(original, 'utf8')).toBe('original-fixture')
  expect(readFileSync(file, 'utf8')).toBe('different-fixture')
  expect(f.manager.cliModels).toHaveBeenCalledTimes(3)
})

test('Codex 전용 홈의 인증 파일이 연결 확인 도중 바뀌면 확인 결과를 저장하지 않는다', async () => {
  const f = fixture()
  f.file(f.cli('npx'))
  f.file(f.cli('codex'), '#!/bin/sh\necho "fixture" > "$CODEX_HOME/auth.json"\necho "Logged in using ChatGPT"\n')
  const report = await f.manage('checkSelected', ['codex'])
  expect(report.results[0].state).toBe('skipped')
  expect(f.manager.cliModels).not.toHaveBeenCalled()
  expect((await f.ctl.inventory(f.manager)).installed.some(row => row.connection)).toBe(false)
})

test('Codex 전용 홈이 잘못됐거나 본체가 어댑터를 가리킬 때는 기본 홈이나 어댑터에서 인증 명령을 실행하지 않는다', async () => {
  const f = fixture()
  f.file(f.cli('npx'))
  const script = '#!/bin/sh\necho "$*" >> "$HOME/unexpected"\necho "Logged in using ChatGPT"\n'
  f.file(f.cli('codex'), script)
  f.env.CODEX_HOME = 'relative'
  await f.manage('checkSelected', ['codex'])
  const row = async () => (await f.ctl.inventory(f.manager)).installed.find(item => item.id === 'codex')
  expect((await row())?.connection?.auth).toBe('unknown')
  delete f.env.CODEX_HOME
  f.link(f.file(f.cli('codex-acp'), script), f.cli('codex'))
  await f.manage('checkSelected', ['codex'])
  expect((await row())?.connection?.auth).toBe('unknown')
  expect(existsSync(join(f.home, 'unexpected'))).toBe(false)
})

test('인증 파일이 없는 프로필도 홈 링크가 바뀌면 이전 계정의 확인을 지운다', async () => {
  const f = fixture()
  f.file(f.cli('npx'))
  f.file(f.cli('codex'), '#!/bin/sh\necho "Logged in using ChatGPT"\n')
  const link = join(f.home, 'current')
  for (const name of ['one', 'two']) mkdirSync(join(f.home, name))
  f.env.CODEX_HOME = f.link(join(f.home, 'one'), link)
  await f.manage('checkSelected', ['codex'])
  const row = async () => (await f.ctl.inventory(f.manager)).installed.find(item => item.id === 'codex')
  expect((await row())?.connection?.auth).toBe('authenticated')
  f.link(join(f.home, 'two'), link)
  expect((await row())?.connection).toBeUndefined()
  expect(f.manager.invalidateModels).toHaveBeenCalledWith('codex')
})

test.each(['claude','codex'])('셸의 인증 키나 서비스 주소가 바뀌면 이전 연결과 모델 목록을 제거한다 · %s', async id => {
  const f = fixture()
  f.file(f.cli('npx'))
  f.file(f.cli('codex'), '#!/bin/sh\necho "Logged in using ChatGPT"\n')
  f.file(f.cli('claude'), '#!/bin/sh\necho \'{"loggedIn":true}\'\n')
  const row = async () => (await f.ctl.inventory(f.manager)).installed.find(r => r.id === id)
  const vars = id === 'codex' ? ['OPENAI_API_KEY','CODEX_CONFIG','OPENAI_BASE_URL'] :
    ['ANTHROPIC_API_KEY','CLAUDE_CODE_OAUTH_TOKEN','ANTHROPIC_BASE_URL']
  for (const name of vars) {
    const report = await f.manage('checkSelected',[id])
    expect((await row())?.connection?.auth).toBe('authenticated')
    f.env.TERM = 'unused-' + name
    expect((await row())?.connection).toBeDefined()
    f.env[name] = name === 'CODEX_CONFIG' ? '{"model":"secret-test"}' : 'secret-test'
    expect((await row())?.connection,name).toBeUndefined()
    expect(f.manager.invalidateModels).toHaveBeenCalledWith(id)
    expect(JSON.stringify([report,await row(),f.ctl.activity()])).not.toContain('secret-test')
  }
})

test('인증 확인 도중 실행 파일이 교체되면 다른 파일에 연결을 시도하지 않는다', async () => {
  const f = fixture()
  f.file(f.cli('claude'), `#!/bin/sh
    [ "$*" = "auth status" ] || exit 2
    /bin/mv "$HOME/next" "$0"
    echo '{"loggedIn":true}'
  `)
  f.file(join(f.home, 'next'))
  const status = await f.manage('checkSelected', ['claude'])
  expect(status.results[0].state).toBe('skipped')
  expect(f.manager.cliModels).not.toHaveBeenCalled()
})

test('같은 이름으로 덮어쓴 명령과 사용자 등록 항목에는 인증 인자를 붙여 실행하지 않는다', async () => {
  const f = fixture()
  const command = f.file(f.cli('claude'), `#!/bin/sh\necho "$*" >> "$HOME/unexpected"\n`)
  f.file(f.cli('codex'), `#!/bin/sh\necho "$*" >> "$HOME/unexpected"\n`)
  f.file(f.cli('npx'))
  f.file(f.cfg, JSON.stringify({ agents: [
    { id: 'claude', name: 'Claude', command, args: ['--profile', 'other'] },
    { id: 'codex', name: 'Codex', command: 'npx', args: ['-y', '@other/codex'] },
    { id: 'custom', name: 'Claude', command: 'claude', args: [] },
  ] }))
  const store = f.store()
  const ids = ['claude', 'codex', 'custom']
  await store.maintenance.manage('checkSelected', ids, f.ask, f.manager)
  const snapshot = await store.maintenance.inventory(f.manager)
  for (const id of ids) expect(snapshot.installed.find(row => row.id === id)?.connection?.auth).toBe('unknown')
  expect(existsSync(join(f.home, 'unexpected'))).toBe(false)
  expect(f.manager.cliModels).toHaveBeenCalledTimes(3)
})

test.each([true,false])('Claude가 알린 만료 시각이 5분 이내면 만료된 인증과 모델을 지운다 · 모델 확인 중 만료 %s', async during => {
  const f = fixture()
  let now = 1_800_000_000_000
  const expires = new Date(now + 20_000).toISOString()
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  try {
    f.file(f.cli('claude'), `#!/bin/sh
      [ "$*" = "auth status" ] || exit 2
      echo '{"loggedIn":true,"authMethod":"oauth","loginExpiresAt":"${expires}","email":"private@example.test"}'
    `)
    f.manager.cliModels.mockImplementation(async () => {
      if (during) now += 20_000
      return []
    })
    const report = await f.manage('checkSelected',['claude'])
    const connection = async () => (await f.ctl.inventory(f.manager)).installed.find(row => row.id === 'claude')?.connection
    if (during) expect(report.results[0].state).toBe('skipped')
    else {
      now += 19_999
      expect(await connection()).toMatchObject({ auth:'authenticated', state:'connected', checkedAt:now - 19_999 })
      expect(JSON.stringify([report, await connection()])).not.toMatch(/private@|loginExpiresAt|validUntil|expiresAt/)
      f.manager.invalidateModels.mockClear()
      now++
    }
    expect(await connection()).toBeUndefined()
    expect(f.ctl.activity().results.some(r => r.state === 'connected')).toBe(false)
    expect(f.manager.invalidateModels).toHaveBeenCalledWith('claude:login')
  } finally { clock.mockRestore() }
})

test('5분이 지난 연결 결과와 시계가 뒤로 이동한 결과는 현황과 목록에서 지우며 재검사하지 않는다', async () => {
  const f = fixture()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
  try {
    await f.manage('checkSelected', ['deepseek'])
    clock.mockReturnValue(1_299_999)
    expect(f.ctl.activity(f.manager).results[0]?.state).toBe('connected')
    clock.mockReturnValue(1_300_000)
    expect(f.ctl.activity(f.manager).results).toEqual([])
    expect((await f.ctl.inventory(f.manager)).installed.some(row => row.connection)).toBe(false)
    expect(f.manager.invalidateModels).toHaveBeenCalledWith('deepseek')
    f.manager.cliModels.mockRejectedValueOnce(new Error('로그인이 필요합니다'))
    await f.manage('checkSelected', ['opencode'])
    clock.mockReturnValue(1_299_999)
    const fresh = await f.ctl.inventory(f.manager)
    expect(fresh.installed.some(row => row.connection)).toBe(false)
    expect(fresh.activity.results).toEqual([])
    expect(f.manager.cliModels).toHaveBeenCalledTimes(2)
  } finally { clock.mockRestore() }
})

test('목록을 읽는 사이 만료되면 연결과 활동 기록을 동시에 비우고 모델도 지운다', async () => {
  const f = fixture()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
  const original = CliScanner.prototype.connectionKey
  const key = vi.spyOn(CliScanner.prototype, 'connectionKey')
  try {
    await f.manage('checkSelected', ['deepseek'])
    clock.mockReturnValue(1_299_999)
    key.mockImplementation(async function (this: CliScanner, ...args) {
      const value = await original.apply(this, args)
      clock.mockReturnValue(1_300_000)
      return value
    })
    const snapshot = await f.ctl.inventory(f.manager)
    expect(snapshot.activity.results).toEqual([])
    expect(snapshot.installed.find(i => i.id === 'deepseek')?.connection).toBeUndefined()
    expect(f.manager.invalidateModels).toHaveBeenCalledWith('deepseek')
  } finally { clock.mockRestore(); key.mockRestore() }
})

test('관리자 없이 활동을 읽어 먼저 만료해도 원래 모델 캐시를 한 번 지운다', async () => {
  const f = fixture()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
  try {
    await f.manage('checkSelected', ['opencode'])
    clock.mockReturnValue(1_300_000)
    expect(f.ctl.activity().results).toEqual([])
    await f.ctl.inventory(f.manager)
    expect(f.manager.invalidateModels).toHaveBeenCalledExactlyOnceWith('opencode')
  } finally { clock.mockRestore() }
})

test('계정이 바뀌면 해당 연결만 지우고 변경 전 시작된 모델 응답도 폐기한다', async () => {
  const f = fixture()
  await f.manage('checkSelected', ['deepseek', 'opencode'])
  f.ctl.invalidate('deepseek', f.manager)
  const current = await f.ctl.inventory(f.manager)
  expect(current.activity.results.map(r => r.id)).toEqual(['opencode'])
  expect(current.installed.filter(i => i.connection).map(i => i.id)).toEqual(['opencode'])
  expect(f.manager.invalidateModels).toHaveBeenCalledWith('deepseek')
  f.manager.cliModels.mockImplementationOnce(async () => {
    f.ctl.invalidate('opencode', f.manager)
    return []
  })
  const report = await f.manage('checkSelected', ['opencode'])
  expect(report.results[0]?.state).toBe('skipped')
  expect((await f.ctl.inventory(f.manager)).installed.some(i => i.connection)).toBe(false)
  expect((await f.manage('checkSelected', ['opencode'])).results[0]?.state).toBe('connected')
})

test('종료 시 진행 중인 연결 결과를 버리고 남은 하네스를 시작하지 않는다', async () => {
  const f = fixture()
  let finish!: () => void
  f.manager.cliModels.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve([]) }))
  const pending = f.manage('checkSelected', ['deepseek','opencode'])
  await vi.waitFor(() => expect(f.manager.cliModels).toHaveBeenCalledOnce())
  f.ctl.cancelChecks()
  f.ctl.cancelChecks()
  finish()
  const report = await pending
  expect(report.results.map(r => r.state)).toEqual(['canceled', 'canceled'])
  expect(f.manager.cliModels).toHaveBeenCalledOnce()
  expect(f.ctl.running).toBe(false)
  expect((await f.ctl.inventory(f.manager)).installed.some(i => i.connection)).toBe(false)
  expect((await f.manage('checkSelected', ['opencode'])).results[0].state).toBe('connected')
})

test('실행 파일 점검 도중 종료하면 인증이나 모델 조회를 시작하지 않는다', async () => {
  const f = fixture()
  const marker = join(f.home, 'auth-started')
  f.file(f.cli('claude'), '#!/bin/sh\nif [ "$1" = auth ]; then : > "' + marker + '"; fi\n')
  const pending = f.manage('checkSelected', ['claude', 'deepseek'])
  f.ctl.cancelChecks()
  expect((await pending).results.map(r => r.state)).toEqual(['canceled','canceled'])
  expect(existsSync(marker)).toBe(false)
  expect(f.manager.cliModels).not.toHaveBeenCalled()
})

test('일괄 확인 중 앞선 항목의 계정이 바뀌면 처리 수를 유지하면서 연결 성공을 취소한다', async () => {
  const f = fixture()
  f.manager.cliModels.mockImplementation(async id => {
    if (id === 'opencode') {
      f.ctl.invalidate('deepseek', f.manager)
      expect(f.ctl.activity().results).toMatchObject([{ id:'deepseek', state:'skipped' }])
    }
    return []
  })
  const report = await f.manage('checkSelected', ['deepseek','opencode'])
  expect(report.results).toMatchObject([{ id:'deepseek', state:'skipped' },{ id:'opencode', state:'connected' }])
  expect((await f.ctl.inventory(f.manager)).installed.filter(i => i.connection).map(i => i.id)).toEqual(['opencode'])
})

test('5분을 넘긴 일괄 확인도 완료 기록을 모두 반환하고 현재 연결만 항목별로 만료한다', async () => {
  const f = fixture()
  const agents = Array.from({ length: 17 }, (_, i) => ({
    id: 'test-' + i, name: 'Test ' + i, command: f.file(f.cli('test-' + i)), args: [],
  }))
  f.file(f.cfg, JSON.stringify({ agents }))
  const { maintenance } = f.store()
  const ids = agents.map(a => a.id)
  let now = 1_000_000
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  try {
    const progress: number[] = []
    f.manager.cliModels.mockImplementation(async () => {
      now += 19_500
      progress.push(maintenance.activity(f.manager).results.length)
      return []
    })
    const report = await maintenance.manage('checkSelected', ids, f.ask, f.manager)
    expect(progress).toEqual(ids.map((_, i) => i))
    expect(report.results.map(r => r.id)).toEqual(ids)
    const snapshot = await maintenance.inventory(f.manager)
    expect(snapshot.installed.find(row => row.id === ids[0])?.connection).toBeUndefined()
    expect(snapshot.installed.find(row => row.id === ids.at(-1))?.connection?.state).toBe('connected')
    expect(snapshot.activity.results).toHaveLength(ids.length)
    now += 300_000
    expect(maintenance.activity(f.manager).results).toEqual([])
    expect(f.manager.cliModels).toHaveBeenCalledTimes(ids.length)
  } finally { clock.mockRestore() }
})

test('직접 버전 조회가 실패했다가 같은 파일에서 성공해도 연결 결과를 유지한다', async () => {
  const f = fixture()
  f.file(f.cli('agy'))
  const inspect = CliScanner.prototype.inspect
  let attempts = 0
  const spy = vi.spyOn(CliScanner.prototype, 'inspect').mockImplementation(async function (this: CliScanner, def, probe = false) {
    const row = await inspect.call(this, def, false)
    if (def.id === 'antigravity' && probe && ++attempts > 1) {
      row.info.version = '1.2.3'
      row.info.versionSource = 'cli'
    }
    return row
  })
  try {
    const row = async () => (await f.ctl.inventory(f.manager)).installed.find(item => item.id === 'antigravity')
    const status = await f.manage('checkSelected', ['antigravity'])
    expect(status.results[0].state).toBe('connected')
    expect(attempts).toBe(0)
    expect((await row())?.version).toBeUndefined()
    expect(await row()).toMatchObject({ version: '1.2.3', connection: { state: 'connected' } })
    expect(f.manager.cliModels).toHaveBeenCalledTimes(1)
  } finally { spy.mockRestore() }
})

test('응답 대기 중 실행 파일이 바뀌면 새 설치본에 이전 결과를 적용하지 않는다', async () => {
  const f = fixture()
  await f.manage('checkSelected', ['opencode'])
  f.manager.cliModels.mockImplementationOnce(async () => {
    f.formula('opencode', 'opencode-v2', '3.0.0')
    return []
  })
  const status = await f.manage('checkSelected', ['opencode'])
  expect(status.results[0]).toMatchObject({ state: 'skipped', message: expect.stringContaining('바뀌었습니다') })
  expect((await f.ctl.inventory(f.manager)).installed.find(row => row.id === 'opencode')?.connection).toBeUndefined()
  expect(f.manager.invalidateModels).toHaveBeenCalledWith('opencode')
})

test('인증 확인 도중 작업이 시작되면 목록 조회를 건너뛰고 잠금을 해제한다', async () => {
  const f = fixture()
  f.file(f.cli('claude'), `#!/bin/sh
    if [ "$*" = "auth status" ]; then
      echo busy > "$HOME/busy"
      echo '{"loggedIn":true}'
    fi
  `)
  f.manager.busyAgent.mockImplementation(id => id === 'claude' && existsSync(join(f.home, 'busy')))
  expect((await f.manage('checkSelected', ['claude'])).results[0].state).toBe('skipped')
  expect(f.manager.cliModels).not.toHaveBeenCalled()
  expect(f.ctl.holds('claude')).toBe(false)
})

test('등록 명령이 사라졌다가 돌아와도 실행 불가로 건너뛴 시점의 예전 성공을 표시하지 않는다', async () => {
  const f = fixture()
  await f.manage('checkSelected', ['deepseek'])
  chmodSync(f.dsh, 0o644)
  expect((await f.manage('checkSelected', ['deepseek'])).results[0].state).toBe('skipped')
  expect(f.manager.invalidateModels).toHaveBeenCalledWith('deepseek')
  chmodSync(f.dsh, 0o755)
  expect((await f.ctl.inventory(f.manager)).installed.find(row => row.id === 'deepseek')?.connection).toBeUndefined()
})

test('가벼운 작업 현황은 실행, 위임, 외부 작업을 합치고 CLI나 설치 도구를 실행하지 않는다', () => {
  const f = fixture()
  const finish = f.agents.beginDelegate(f.agents.all.find(def => def.id === 'deepseek')!)
  f.manager.busyAgent.mockImplementation(id => id === 'opencode')
  f.externalBusy.mockImplementation(id => id === 'codex')
  expect(f.ctl.activity(f.manager).busyIds).toEqual(['codex','opencode','deepseek'])
  finish()
  f.manager.busyAgent.mockReturnValue(false)
  f.externalBusy.mockReturnValue(false)
  expect(f.ctl.activity(f.manager).busyIds).toEqual([])
  expect(f.manager.cliModels).not.toHaveBeenCalled()
  expect(f.run).not.toHaveBeenCalled()
})

test('승인 취소, 승인 중 세션 시작과 링크 바꿔치기 시 설치 도구를 실행하지 않는다',async () => {
  const f=fixture()
  f.ask.mockResolvedValueOnce(false)
  expect((await f.manage('uninstall','deepseek')).results[0].state).toBe('canceled')
  expect(f.ask.mock.calls[0][0]).toContain(f.dsh)
  f.ask.mockImplementationOnce(async () => { f.manager.busyAgent.mockReturnValue(true); return true })
  expect((await f.manage('update','deepseek')).results[0].state).toBe('skipped')
  f.manager.busyAgent.mockReturnValue(false)
  f.ask.mockImplementationOnce(async () => { f.formula('opencode','opencode-v2','2.5.5'); return true })
  expect((await f.manage('uninstall','opencode')).results[0].state).toBe('skipped')
  expect(f.run).not.toHaveBeenCalled()
})

test('일괄 업데이트는 사용 중인 항목을 제외하고 순서대로 수행하며 한 건의 실패로 멈추지 않는다',async () => {
  const f=fixture()
  f.formula('omp','omp','19.6.0')
  f.manager.busyAgent.mockImplementation(id=>id==='omp')
  let running=0
  f.run.mockImplementation(async cmd=>{
    expect(++running).toBe(1)
    try {
      expect(f.ctl.activity().action).toBe('updateAll')
      expect(f.ctl.holds(cmd.file===f.npm?'deepseek':'opencode')).toBe(true)
      await expect(f.manage('update','deepseek')).rejects.toThrow('진행 중')
      if (cmd.file===f.brewBin) throw Error('SECRET')
      if (cmd.args[0]==='view') return '"0.3.1"'
      f.manifest('0.3.1')
      return ''
    } finally { running-- }
  })
  const report = await f.manage('updateAll')
  expect(f.ask).toHaveBeenCalledTimes(1)
  expect(f.ask.mock.calls[0][0]).toContain('대용량 이미지')
  expect(f.ask.mock.calls[0][0]).not.toContain('Oh My Pi')
  expect(report.results.find(r=>r.id==='omp')?.state).toBe('skipped')
  expect(report.results.find(r=>r.id==='opencode')?.state).toBe('failed')
  expect(report.results.find(r=>r.id==='deepseek')).toMatchObject({state:'updated',message:'0.3.0-rc.2 → 0.3.1'})
  expect(JSON.stringify(report)).not.toContain('SECRET')
  expect(f.run.mock.calls.map(c=>c[0])).toEqual([
    {file:f.brewBin,args:['upgrade','--formula','opencode-v2']},
    {file:f.npm,args:['view','@deepseek-ai/dsh@latest','version','--json']},
    {file:f.npm,args:['install','--global','--prefix',f.npmPrefix,'--no-fund','--no-audit','@deepseek-ai/dsh@0.3.1']},
  ])
  expect(f.ctl.running).toBe(false)
  expect(f.ctl.holds('deepseek')).toBe(false)
  expect(report.results).toHaveLength(report.total)
})

test('이미 최신인 dsh를 덮어쓰지 않고 버전 조회 중 바뀐 파일을 감지한다',async () => {
  const f=fixture()
  f.run.mockResolvedValueOnce('"0.3.0-rc.2"')
  expect((await f.manage('update','deepseek')).results[0].state).toBe('current')
  f.run.mockImplementationOnce(async ()=>{ f.manifest('0.3.0'); return '"0.3.1"' })
  expect((await f.manage('update','deepseek')).results[0].state).toBe('skipped')
  expect(f.run).toHaveBeenCalledTimes(2)
  expect(compareVersion('1.0.0-rc.2','1.0.0-rc.10')).toBeLessThan(0)
  expect(compareVersion('1.0.0','1.0.0-rc.2')).toBeGreaterThan(0)
  expect(()=>compareVersion('1.2.3;rm','1.0.0')).toThrow()
})

test('제거 시 확인한 전역 패키지 하나만 지정하고 완료 후 사용을 끈다',async () => {
  const f=fixture()
  f.run.mockImplementationOnce(async ()=>{unlinkSync(f.dsh); return ''})
  expect((await f.manage('uninstall','deepseek')).results[0].state).toBe('removed')
  expect(f.run.mock.calls[0][0]).toEqual({file:f.npm,args:['uninstall','--global','--prefix',f.npmPrefix,'--no-fund','--no-audit','@deepseek-ai/dsh']})
  expect(f.deactivate).toHaveBeenCalledWith('deepseek')
  expect(f.store().settings().find(c=>c.id==='deepseek')).toMatchObject({installed:false,enabled:false})
  expect(f.store().settings().find(c=>c.id==='opencode')?.enabled).toBe(true)
  expect(readFileSync(f.cfg,'utf8')).not.toContain('sessions')
  f.run.mockImplementationOnce(async ()=>{unlinkSync(f.opencode);return ''})
  expect((await f.manage('uninstall','opencode')).results[0].state).toBe('removed')
  expect(f.run.mock.calls[1][0].args).toEqual(['uninstall','--formula','opencode-v2'])
})

test('Codex 단독 설치는 npx에 손대지 않고 업데이트 명령 지원을 확인한다',async () => {
  const f=fixture()
  f.file(f.cli('npx'))
  expect((await f.manage('update','codex')).results[0].state).toBe('skipped')
  const root=join(f.home,'.codex/packages/standalone/releases/1.2.3')
  f.file(join(root,'codex-package.json'),JSON.stringify({variant:'codex',entrypoint:'bin/codex',version:'1.2.3'}))
  const native=f.link(f.file(join(root,'bin/codex')),f.cli('codex'))
  expect((await f.manage('uninstall','codex')).results[0].state).toBe('skipped')
  expect(f.run).not.toHaveBeenCalled()
  f.run.mockResolvedValueOnce('usage: codex')
  expect((await f.manage('update','codex')).results[0].state).toBe('failed')
  f.run.mockResolvedValueOnce('Commands:\n   update   Update CLI\n')
  expect((await f.manage('update','codex')).results[0].state).toBe('current')
  expect(f.run.mock.calls.map(c=>c[0])).toEqual([{file:native,args:['--help']},{file:native,args:['--help']},{file:native,args:['update']}])
})

test('출처가 불명확한 실행 파일은 직접 관리하며 자체 설치 CLI는 정해진 동작만 수행한다',async()=>{
  const f=fixture()
  f.file(f.cli('muse'))
  f.file(f.cli('hermes'))
  const scanner = new CliScanner(f.path, f.roots)
  expect((await scanner.inspect(f.agents.all.find(a=>a.id==='muse')!)).info.update).toBe(false)
  expect((await scanner.inspect(f.agents.all.find(a=>a.id==='hermes')!)).info.update).toBe(false)
  const cmd = {prefix:f.local,file:f.cli('muse'),target:'muse',fingerprint:'verified',kind:'muse' as const}
  await install(cmd,false,'1.5.1-R11278.1',f.run,async()=>{})
  expect(f.run.mock.calls[0][0]).toEqual({file:f.cli('muse'),args:[],museInstall:true})
  await expect(install(cmd,true,undefined,f.run,async()=>{})).rejects.toThrow(UpdateError)
})

test('실행 링크 하나만 휴지통 대상으로 전달하고 별도 Codex 패키지와 npx를 보존한다',async()=>{
  const f=fixture()
  const npx=f.file(f.cli('npx'))
  const dir=join(f.home,'.codex/packages/standalone/releases/1.2.3')
  f.file(join(dir,'codex-package.json'),JSON.stringify({variant:'codex',entrypoint:'bin/codex',version:'1.2.3'}))
  const original=f.file(join(dir,'bin/codex'))
  const link=f.link(original,f.cli('codex'))
  await f.ctl.reveal('codex')
  expect(f.reveal).toHaveBeenCalledWith(link)
  await expect(f.ctl.reveal('/bin/ls')).rejects.toThrow()
  f.ask.mockResolvedValueOnce(false)
  expect((await f.manage('trash','codex')).results[0].state).toBe('canceled')
  expect(f.ask.mock.calls[0][0]).toContain('링크')
  expect(f.trash).not.toHaveBeenCalled()
  expect((await f.manage('trash','codex')).results[0].state).toBe('removed')
  expect(f.trash).toHaveBeenCalledWith(link)
  expect(f.trash).toHaveBeenCalledTimes(1)
  expect(existsSync(original)).toBe(true)
  expect(existsSync(npx)).toBe(true)
  expect(f.run).not.toHaveBeenCalled()
})

test('패키지 관리 항목과 확인 도중 바뀐 바이너리는 휴지통 대상으로 전달하지 않는다',async()=>{
  const f=fixture()
  expect((await f.manage('trash','deepseek')).results[0].state).toBe('skipped')
  f.file(f.cli('agy'))
  f.ask.mockImplementationOnce(async()=>{
    f.link(f.file(join(f.home,'other')),f.cli('agy'))
    return true
  })
  expect((await f.manage('trash','antigravity')).results[0].state).toBe('skipped')
  expect(f.trash).not.toHaveBeenCalled()
  expect(f.run).not.toHaveBeenCalled()
})

test('Codex 이미지가 생성 중인 경우 목록 제거와 업데이트를 모두 보류한다',async()=>{
  const f=fixture()
  f.file(f.cli('npx'))
  const dir=join(f.home,'.codex/packages/standalone/releases/1.2.3')
  f.file(join(dir,'codex-package.json'),JSON.stringify({variant:'codex',entrypoint:'bin/codex',version:'1.2.3'}))
  f.link(f.file(join(dir,'bin/codex')),f.cli('codex'))
  f.externalBusy.mockImplementation(id=>id==='codex')
  for (const action of ['hide','update','trash']) {
    expect((await f.manage(action,'codex')).results[0].state).toBe('skipped')
  }
  expect(f.ask).not.toHaveBeenCalled()
  expect(f.run).not.toHaveBeenCalled()
  expect(f.trash).not.toHaveBeenCalled()
})

test('Finder에서 설치 경로가 빠져도 기본 CLI와 하위 역할을 중복 없이 다시 연결한다',async()=>{
  const f=fixture()
  const file=f.file(f.cli('agy'))
  const index=createSessionIndex(join(f.home,'index.json'))
  const store=()=>createAgentStore(f.cfg,'/does-not-exist',index,{roots:f.roots,run:f.run})
  const a=store()
  expect(a.choices).toEqual([])
  const inv=await a.maintenance.inventory(f.manager)
  expect(inv.candidates.find(c=>c.registered==='antigravity')).toMatchObject({connectPath:true,path:file})
  await a.maintenance.manage('connect','antigravity',f.ask,f.manager)
  expect(f.ask.mock.calls[0][0]).toContain('자동 허용')
  expect(f.run).not.toHaveBeenCalled()
  const refreshed=store()
  expect(refreshed.all.filter(d=>d.id==='antigravity')).toHaveLength(1)
  expect(refreshed.enabled[0]).toMatchObject({id:'antigravity',command:file,args:['acp'],approval:'auto',subagent:true})
  expect((await refreshed.maintenance.inventory(f.manager)).candidates.find(c=>c.registered==='antigravity')?.connectPath).toBeUndefined()
})

test.each([true,false])('Muse 연결 확인창에서 본체가 바뀌면 런처만 보고 경로를 등록하지 않는다 · 버전 변경 %s', async versionChange => {
  const f = fixture()
  const index = createSessionIndex(join(f.home,'index.json'))
  const body = f.file(f.cli('muse-bin-1.2.3'))
  f.file(f.cli('.muse-version'), '1.2.3')
  f.file(f.cli('muse'), 'MUSE_LAUNCHER_INSTALL:-0\nupdate_binary "$dir"\nmuse-stable')
  const a = createAgentStore(f.cfg, '/does-not-exist', index, { roots:f.roots, run:f.run })
  const report = await a.maintenance.manage('connect','muse', async () => {
    if (versionChange) {
      f.file(f.cli('.muse-version'), '1.2.4')
      f.file(f.cli('muse-bin-1.2.4'))
    } else {
      unlinkSync(body)
      f.file(body, '#!/bin/sh\nexit 5\n')
    }
    return true
  }, f.manager)
  expect(report.results[0]?.state).toBe('skipped')
  expect(f.manager.agentChanged).not.toHaveBeenCalled()
  expect(existsSync(f.cfg)).toBe(false)
})

test('프로바이더 목록은 미설치 항목도 표시하고 Claude를 실행하지 않으며 Pi와 OMP를 구분한다', async () => {
  const f = fixture()
  for (const bin of ['pi','omp','copilot','claude','npx','uvx']) f.file(f.cli(bin))
  const read = async () => (await f.ctl.inventory(f.manager)).providers
  const catalog = await read()
  expect(new Set(catalog.map(c=>c.catalogId)).size).toBe(48)
  expect(catalog.find(c=>c.catalogId==='claude')).toMatchObject({path:f.cli('claude'),registered:'claude'})
  expect(catalog.find(c=>c.catalogId==='pi')).toMatchObject({command:'pi-acp',path:null,registered:'pi'})
  expect(catalog.find(c=>c.catalogId==='omp')).toMatchObject({args:['--mode','acp'],path:f.cli('omp')})
  expect(catalog.find(c=>c.catalogId==='copilot')).toMatchObject({args:['--acp','--stdio'],path:f.cli('copilot')})
  expect(catalog.find(c=>c.catalogId==='fast-agent')).toMatchObject({runner:'uvx',args:['--from','fast-agent-acp==0.10.47','fast-agent-acp','-x']})
  expect(catalog.filter(c=>c.runner==='npx').length).toBeGreaterThan(10)
  expect(f.agents.settings().find(c=>c.id==='pi')?.enabled).toBe(false)
  f.file(f.cli('pi-acp'))
  expect(f.agents.settings().find(c=>c.id==='pi')).toMatchObject({installed:true,enabled:true})
  expect(f.agents.choices.map(c=>c.id)).toEqual(expect.arrayContaining(['pi','omp','copilot']))
  expect(f.agents.choices.some(c=>['claude','gemini','goose'].includes(c.id))).toBe(false)
  expect(f.run).not.toHaveBeenCalled()
})

test('직접 설치한 CLI를 먼저 사용하고 실행기 항목은 추가를 확인한 뒤에만 등록한다', async () => {
  const f = fixture()
  for (const bin of ['npx','gemini','cursor-agent']) f.file(f.cli(bin))
  const providers = (await f.ctl.inventory(f.manager)).providers
  expect(providers.find(c=>c.catalogId==='gemini')).toMatchObject({command:f.cli('gemini'),args:['--acp']})
  expect(providers.find(c=>c.catalogId==='cursor')).toMatchObject({command:f.cli('cursor-agent'),args:['acp']})
  const item = providers.find(c=>c.catalogId==='cline')!
  expect(item).toMatchObject({command:f.cli('npx'),args:['-y','cline@3.0.73','--acp']})
  f.ask.mockResolvedValueOnce(false)
  expect(await f.agents.save(item, f.ask, f.manager)).toBe(false)
  expect(f.ask.mock.calls[0][0]).toContain('내려받아')
  expect(f.agents.choices.some(c=>c.id==='cline')).toBe(false)
  expect(await f.agents.save(item,f.ask,f.manager)).toBe(true)
  expect(f.store().choices.find(c=>c.id==='cline')).toBeDefined()
  const added = (await f.ctl.inventory(f.manager)).providers
  expect(added.find(c=>c.catalogId==='cline')?.registered).toBe('cline')
  expect(added.find(c=>c.catalogId==='auggie')?.registered).toBeUndefined()
  const row = (await f.ctl.inventory(f.manager)).installed.find(c=>c.id==='cline')
  expect(row).toMatchObject({uninstall:false,update:false,runner:'npx'})
  expect(row?.note).toContain('공용 실행기')
  expect((await f.manage('hide','cline')).results[0].state).toBe('removed')
  expect(existsSync(f.cli('npx'))).toBe(true)
  expect(f.run).not.toHaveBeenCalled()
})

test('실제 실행기 경유로 stderr의 agy 도움말을 읽고 교체 전후 버전까지 확인한다', async () => {
  const f = fixture()
  const state = join(f.local,'bin','agy-version')
  f.file(state,'1.5.9')
  f.file(f.cli('agy'), [
    '#!/bin/sh',
    'state="$(dirname "$0")/agy-version"',
    'case "$1" in',
    '  --help) printf "Available subcommands:\\n  \\033[1mupdate\\033[0m          Update CLI\\n" >&2 ;;',
    '  --version) cat "$state" ;;',
    '  update) echo "1.6.0" > "$state" ;;',
    '  *) exit 77 ;;',
    'esac',
  ].join('\n'))
  f.run.mockImplementation(runInstaller)
  expect((await f.ctl.inventory(f.manager)).installed.find(i=>i.id==='antigravity')?.updateCommand).toBe(f.cli('agy') + ' update')
  expect(f.run).not.toHaveBeenCalled()
  expect((await f.manage('update','antigravity')).results[0]).toMatchObject({state:'updated',message:'1.5.9 → 1.6.0'})
  expect(f.run.mock.calls.map(([c])=>c.args)).toEqual([['--help'],['--version'],['update'],['--version']])
  expect((await f.manage('update','antigravity')).results[0]).toMatchObject({state:'current',message:'버전 유지 · 1.6.0'})
})

test('Claude의 update|upgrade 표기를 지원하고 승인한 링크의 실제 버전을 다시 읽는다', async () => {
  const f = fixture()
  const point = (version: string) => f.link(f.file(join(f.local,'share/claude/versions',version)), f.cli('claude'))
  const file = point('2.1.345')
  f.run.mockImplementation(async cmd => {
    if (cmd.args[0] === '--help') return '  update|upgrade                        Check for updates and install if available'
    point('2.1.346')
    return ''
  })
  expect((await f.manage('update','claude')).results[0]).toMatchObject({state:'updated',message:'2.1.345 → 2.1.346'})
  expect(f.ask.mock.calls[0][0]).toContain(file + ' update')
  expect(f.run.mock.calls[1][0]).toEqual({file,args:['update']})
  expect((await f.manage('trash','claude')).results[0].state).toBe('skipped')
  expect(f.trash).not.toHaveBeenCalled()
})

test('전용 명령이 없거나 버전 조회 중 설치본이 바뀌면 중단한다', async () => {
  const f = fixture()
  const file = f.file(f.cli('agy'))
  f.run.mockResolvedValueOnce('  update-cache   Refresh\n  --update  enabled\n  upgrade  broken\n  update through the package manager')
  expect((await f.manage('update','antigravity')).results[0]).toMatchObject({state:'failed',message:expect.stringContaining('도움말')})
  f.run.mockResolvedValueOnce('  update  Update CLI').mockImplementationOnce(async () => {
    f.link(f.file(join(f.home,'replacement')),file)
    return '1.5.0'
  })
  expect((await f.manage('update','antigravity')).results[0].state).toBe('skipped')
  expect(f.run.mock.calls.map(([c])=>c.args)).toEqual([['--help'],['--help'],['--version']])
})

test('Hermes는 옵션 지원을 먼저 확인하고 같은 릴리스의 Git 커밋 변경도 표시한다', async () => {
  const f = fixture()
  const dir = join(f.home,'.hermes/hermes-agent')
  const file = f.file(f.cli('hermes'),'exec "'+dir+'/venv/bin/python" "'+dir+'/hermes" "$@"')
  const help = '    update              Update Hermes Agent to the latest version'
  f.run.mockResolvedValueOnce(help).mockResolvedValueOnce('usage: hermes update [--backup] [--no-gateway-restart]')
  expect((await f.manage('update','hermes')).results[0]).toMatchObject({state:'failed',message:expect.stringContaining('--yes')})
  expect(f.run).toHaveBeenCalledTimes(2)
  f.run.mockResolvedValueOnce(help).mockResolvedValueOnce('usage: hermes update [--backup] [--yes] [--no-gateway-restart]')
    .mockResolvedValueOnce('Hermes Agent v0.21.3 (2026.9.14) · upstream f639e171\nPython: 3.11.15')
    .mockResolvedValueOnce('').mockResolvedValueOnce('Hermes Agent v0.21.3 (2026.9.14) · upstream a1234567')
  expect((await f.manage('update','hermes')).results[0]).toMatchObject({state:'updated',message:'0.21.3+f639e171 → 0.21.3+a1234567'})
  expect(f.run.mock.calls[5][0]).toEqual({file,args:['update','--yes','--no-gateway-restart','--backup']})
  expect(f.ask.mock.calls[1][0]).toContain('자동 승인')
})

test('Muse 런처는 활성 바이너리와 빌드 번호로 검증하며 실행 파일이 없으면 성공 처리하지 않는다', async () => {
  const f = fixture()
  const muse = f.file(f.cli('muse'),'MUSE_LAUNCHER_INSTALL:-0\nupdate_binary "$dir"\nmuse-stable')
  const version = (v:string) => { f.file(f.cli('.muse-version'),v+'\n'); f.file(f.cli('muse-bin-'+v)) }
  version('1.5.1-R9.1')
  f.run.mockImplementationOnce(async () => {version('1.5.1-R10.1');return ''})
  expect((await f.manage('update','muse')).results[0]).toMatchObject({state:'updated',message:'1.5.1-R9.1 → 1.5.1-R10.1'})
  expect(f.ask.mock.calls[0][0]).toContain('MUSE_LAUNCHER_INSTALL=1 '+muse)
  f.run.mockImplementationOnce(async () => {unlinkSync(f.cli('muse-bin-1.5.1-R10.1'));return ''})
  expect((await f.manage('update','muse')).results[0].state).toBe('failed')
})

test('독립 OpenCode는 upgrade 별칭과 curl 지원을 확인하고 Homebrew보다 앞선 선택 경로를 이용한다', async () => {
  const f = fixture()
  const file = f.file(join(f.home,'.opencode/bin/opencode'))
  const store = createAgentStore(f.cfg,dirname(file)+delimiter+f.path,createSessionIndex(join(f.home,'sessions.json')),{roots:f.roots,run:f.run})
  f.run.mockResolvedValueOnce('  upgrade, update    Upgrade OpenCode to the latest or a specific version')
    .mockResolvedValueOnce('  --method, -m choice    Installation method to use (choices: curl, npm, pnpm, bun, yarn, vp, brew, winget)')
    .mockResolvedValueOnce('opencode v2.5.1').mockResolvedValueOnce('').mockResolvedValueOnce('opencode v2.6.3')
  const result = await store.maintenance.manage('update','opencode',f.ask,f.manager)
  expect(result.results[0]).toMatchObject({state:'updated',message:'2.5.1 → 2.6.3'})
  expect(f.run.mock.calls[3][0]).toEqual({file,args:['upgrade','--method','curl']})
})

test('Homebrew 포뮬러의 tap과 cask를 구분하고 출처가 불일치하면 중단한다', async () => {
  const f = fixture()
  f.file(join(f.brew,'Cellar/opencode-v2/2.5.1/INSTALL_RECEIPT.json'),JSON.stringify({source:{tap:'anomalyco/tap'}}))
  f.link(f.file(join(f.brew,'Caskroom/claude-code@latest/2.1.346/claude')),join(f.brew,'bin/claude'))
  const inventory = (await f.ctl.inventory(f.manager)).installed
  expect(inventory.find(i=>i.id==='claude')?.updateCommand).toBe(f.brewBin+' upgrade --cask claude-code@latest')
  expect(inventory.find(i=>i.id==='opencode')?.updateCommand).toBe(f.brewBin+' upgrade --formula anomalyco/tap/opencode-v2')
  await f.manage('update','claude')
  expect(f.run.mock.calls[0][0]).toEqual({file:f.brewBin,args:['upgrade','--cask','claude-code@latest']})
  f.run.mockImplementationOnce(async () => {f.formula('opencode','opencode','2.6.3');return ''})
  expect((await f.manage('update','opencode')).results[0]).toMatchObject({state:'failed',message:expect.stringContaining('출처')})
  f.link(f.file(join(f.brew,'Caskroom/other/2.1.346/claude')),join(f.brew,'bin/claude'))
  expect((await f.manage('update','claude')).results[0].state).toBe('skipped')
  f.file(join(f.brew,'Cellar/opencode/2.6.3/INSTALL_RECEIPT.json'),JSON.stringify({source:{tap:'other/tap'}}))
  expect((await f.manage('update','opencode')).results[0].state).toBe('skipped')
  expect(f.run).toHaveBeenCalledTimes(2)
})

test('npm의 잘못된 응답, 설치 버전 불일치와 다운그레이드를 성공 처리하지 않는다', async () => {
  const f = fixture()
  f.run.mockResolvedValueOnce('invalid SECRET')
  expect((await f.manage('update','deepseek')).results[0]).toMatchObject({state:'failed',message:expect.not.stringContaining('SECRET')})
  f.run.mockResolvedValueOnce('"0.3.1"').mockResolvedValueOnce('')
  expect((await f.manage('update','deepseek')).results[0]).toMatchObject({state:'failed',message:expect.stringContaining('0.3.1')})
  f.run.mockImplementationOnce(async () => { f.formula('opencode','opencode-v2','2.4.0');return '' })
  expect((await f.manage('update','opencode')).results[0]).toMatchObject({state:'failed',message:expect.stringContaining('낮아졌습니다')})
  expect(verifyVersions('2.5.1','2.5.1_1')).toBe('updated')
  expect(()=>verifyVersions('2.5.1_2','2.5.1_1')).toThrow()
})

test('종료 코드 0의 명시적 오류와 버전 확인 실패 시 원문을 노출하지 않는다', async () => {
  const f = fixture()
  const file = f.file(f.cli('agy'),'#!/bin/sh\necho "Error: update failed SECRET" >&2\nexit 0\n')
  await expect(runInstaller({file,args:['update']})).rejects.toThrow(/^설치 도구가 작업을 완료하지 못했습니다\.$/)
  f.run.mockResolvedValueOnce('  update      Update CLI').mockResolvedValueOnce('1.5.9').mockResolvedValueOnce('').mockResolvedValueOnce('unknown SECRET')
  const result = (await f.manage('update','antigravity')).results[0]
  expect(result).toMatchObject({state:'failed',message:expect.stringContaining('업데이트 결과 확인 중')})
  expect(result.message).not.toContain('SECRET')
  expect(f.ctl.activity().phase).toBeUndefined()
})
