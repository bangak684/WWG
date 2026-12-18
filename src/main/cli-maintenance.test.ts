import { realpathSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { createAgentStore, createSessionIndex } from './agents'
import { CliScanner } from './cli-inventory'
import { compareVersion, install, type InstallCommand, UpdateError } from './cli-installer'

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
  const store = () => createAgentStore(cfg,path,index,{roots,run,trash,reveal,externalBusy,deactivate})
  const manager = { busyAgent: vi.fn((_id:string)=>false),agentChanged:vi.fn() }
  const agents = store()
  const ctl = agents.maintenance
  const manage = (op:unknown,id?:unknown) => ctl.manage(op,id,ask,manager)
  return {home,roots,path,run,trash,reveal,externalBusy,deactivate,ask,store,manager,agents,ctl,manage,cli,file,link,formula,manifest,brew,local,npmPrefix,npm,brewBin,dshDir,dsh,opencode,cfg}
}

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
  expect(candidates.filter(c=>c.manual)).toHaveLength(1)
  expect(candidates.some(c=>/other|claude|kimi/i.test(c.command))).toBe(false)
  expect((await f.ctl.inventory(f.manager,'other')).candidates.find(c=>c.manual&&c.name==='other')?.path).toBe(f.cli('other'))
  await expect(f.ctl.inventory(f.manager,'gemini\n')).rejects.toThrow()
  expect(f.run).not.toHaveBeenCalled()
  expect(existsSync(marker)).toBe(false)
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
  for(const [op,id] of [['run','deepseek'],['update','../dsh'],['uninstall',{command:'/bin/sh'}],['updateAll','deepseek'],['hide','claude'],['update','-v']]) {
    await expect(f.manage(op,id)).rejects.toThrow('잘못된 요청')
  }
  f.file(join(f.dshDir,'package.json'), JSON.stringify({name:'third-party',version:'1.0.0',bin:{dsh:'lib/bin.js'}}))
  f.link(f.file(join(f.brew,'Cellar','other','1.0.0','bin/opencode')),f.opencode)
  await f.manage('updateAll')
  expect(f.ask).not.toHaveBeenCalled()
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
  await install(cmd,false,undefined,f.run,async()=>{})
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

test('프로바이더 목록은 미설치 항목도 표시하고 Claude를 실행하지 않으며 Pi와 OMP를 구분한다', async () => {
  const f = fixture()
  for (const bin of ['pi','omp','copilot','claude','npx','uvx']) f.file(f.cli(bin))
  const read = async () => (await f.ctl.inventory(f.manager)).providers
  const catalog = await read()
  expect(new Set(catalog.map(c=>c.catalogId)).size).toBe(48)
  expect(catalog.find(c=>c.catalogId==='claude')).toMatchObject({paused:true,path:null})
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
  expect(row).toMatchObject({uninstall:false,update:false})
  expect(row?.note).toContain('공용 실행기')
  expect((await f.manage('hide','cline')).results[0].state).toBe('removed')
  expect(existsSync(f.cli('npx'))).toBe(true)
  expect(f.run).not.toHaveBeenCalled()
})
