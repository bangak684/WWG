// 명시적으로 실행하는 설치 CLI 연동 검사. 별도 HOME, 임시 데이터, 루프백 SSE만 사용한다.
// npm run test:installed -- codex deepseek claude team team-deepseek team-claude native native-deepseek native-claude build build-deepseek build-claude guarded guarded-deny readonly blocked blocked-claude blocked-deepseek
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { build } from 'vite'
import sharp from 'sharp'
import { testServer } from './server.mjs'
import { verifyCodexHistory } from './codex-history.mjs'

const tests = process.argv.slice(2)
if (!tests.length) tests.push('codex','deepseek','team','team-deepseek')
assert(tests.every(k => ['codex','deepseek','claude','team','team-deepseek','team-claude','native','native-deepseek','native-claude','build','build-deepseek','build-claude','guarded','guarded-deny','readonly','blocked','blocked-claude','blocked-deepseek'].includes(k)))
const isTeam = name => /^(team|native|build|blocked|guarded|readonly)/.test(name)
const lead = name => name === 'readonly' ? 'deepseek' : name.startsWith('guarded') ? 'codex' : name.replace(/^(?:team|native|build|blocked)-?/,'') || 'codex'
const member = name => !name.startsWith('build') && lead(name) === 'deepseek' ? 'codex' : 'deepseek'
const needs = new Set(tests.flatMap(k => isTeam(k) ? [lead(k),member(k)] : [k]))
const pixel = { mediaType:'image/png', data:'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAAAA1BMVEVqWs7esilFAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAGUlEQVRIie3BgQAAAADDoPlT3+AEVQEA0DEJMAAByFz+gAAAAABJRU5ErkJggg==' }
const root = mkdtempSync(join(tmpdir(),'wwg-isolated-'))
mkdirSync('release',{ recursive:true })
const outDir = mkdtempSync(resolve('release/qa-installed-'))
const ticket = 'test-' + randomUUID()
let manager, server
async function main() {
  // CLI와 SDK가 대화 목록을 읽을 때도 테스트 전용 홈만 사용한다.
  process.env.HOME = root
  process.env.CLAUDE_CONFIG_DIR = join(root,'claude')
  await build({ configFile:false, logLevel:'warn', build:{ ssr:'scripts/installed/entry.ts',outDir,minify:false } })
  const kit = await import(pathToFileURL(join(outDir,'entry.js')).href)
  const dirs = process.env.PATH.split(delimiter)
  const binary = name => {
    const path = kit.executablePath(name, dirs)
    assert(path, name + ' 실행 파일이 PATH에 없습니다.')
    return path
  }
  const subdir = name => {
    const dir = join(root,name)
    mkdirSync(dir,{ recursive:true })
    return dir
  }
  const dir = subdir('project')
  server = await testServer(ticket)
  const local = server.url
  const baseURL = local + '/v1'
  const env = {
    PATH:process.env.PATH, HOME:root, USER:'wwg-check', SHELL:'/bin/zsh', LANG:'en_US.UTF-8', TMPDIR:subdir('tmp'),
    CODEX_HOME:subdir('codex'), DSH_HOME:subdir('dsh'), CLAUDE_CONFIG_DIR:subdir('claude'),
    XDG_CONFIG_HOME:subdir('config'), XDG_CACHE_HOME:subdir('cache'), XDG_DATA_HOME:subdir('data'),
    NO_PROXY:'127.0.0.1,localhost', no_proxy:'127.0.0.1,localhost',
    HTTP_PROXY:local, HTTPS_PROXY:local, ALL_PROXY:local, http_proxy:local, https_proxy:local,
    NO_BROWSER:'1', CI:'1', NO_COLOR:'1', DISABLE_AUTOUPDATER:'1', DO_NOT_TRACK:'1', DISABLE_TELEMETRY:'1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1', CLAUDE_CODE_DISABLE_AUTO_MEMORY:'1',
    OPENAI_BASE_URL:baseURL, CODEX_API_KEY:ticket, OPENAI_API_KEY:ticket, WWG_TEST_TOKEN:ticket,
    ANTHROPIC_API_KEY:ticket, ANTHROPIC_BASE_URL:local,
  }
  if (needs.has('codex')) {
    env.CODEX_PATH = binary('codex')
    writeFileSync(join(env.CODEX_HOME,'config.toml'), [
      'model_provider = "wwg_local"', 'model = "gpt-5.4"', 'cli_auth_credentials_store = "file"',
      'check_for_update_on_startup = false', '[analytics]', 'enabled = false',
      '[model_providers.wwg_local]', 'name = "WWG local"', 'wire_api = "responses"',
      'base_url = "' + baseURL + '"', 'env_key = "WWG_TEST_TOKEN"', 'request_max_retries = 0', 'stream_max_retries = 0',
    ].join('\n'))
  }
  const model = 'wwg-flash'
  const patch = join(root,'local.json')
  writeFileSync(patch, JSON.stringify([
    { id:'llm-pi-ai',config:{ providers:{ wwgqa:{ displayName:'WWG QA',api:'openai-completions',apiKeyEnv:'WWG_TEST_TOKEN',
      baseURL,models:[{ id:model,name:'WWG mock',contextWindow:128000,maxTokens:8192,input:['text','image'] }] } } } },
    { id:'agent-default-model',config:{ provider:'wwgqa',model } },
    { id:'acp',config:{ provider:'wwgqa',model } },
  ]))
  const index = kit.createSessionIndex(join(root,'sessions.json'))
  const usage = kit.createUsageStore(join(root,'usage.json'))
  const agents = {}
  if (needs.has('codex')) agents.codex = kit.acpSdk({ id:'codex',name:'Codex',command:binary('codex-acp'),args:[] },index)
  if (needs.has('deepseek')) agents.deepseek = kit.acpSdk({ id:'deepseek',name:'DeepSeek',command:binary('dsh'),args:['acp','--patch',patch] },index)
  const claudeSdk = needs.has('claude') ? await import('@anthropic-ai/claude-agent-sdk') : undefined
  const sdk = claudeSdk ? {
    query:kit.localClaudeQuery(claudeSdk.query,() => binary('claude')),
    listSessions:claudeSdk.listSessions,getSessionMessages:claudeSdk.getSessionMessages,
  } : {}
  const samples = new Map()
  const children = new Map()
  const noKeychain = async () => { throw new Error('임시 데이터 저장 중 키체인을 요청했습니다.') }
  const turns = new kit.TurnStore(subdir('turns'),{ available:noKeychain,encrypt:noKeychain,decrypt:noKeychain })
  let desk
  manager = new kit.SessionManager({ env, sdk, agents, usage, turns,
    dshMeter:kit.dshUsage(join(env.DSH_HOME,'sessions'),usage,index.registered).session,
    readGit:async () => ({ isRepo:false, branch:null,changes:[] }),
    canDelegate:(v,n) => desk.canDelegate(v,n),
    delegate:(input,d) => desk.collaborate({ type:'team',...input },d),
    cancelTeam:id => desk.cooperation.cancel(id),
    turnEnded:(key,error) => desk.result(key,error),
    emit:e => {
      desk?.observe(e)
      if (e.type === 'patch' && e.patch.turnLive && e.patch.turnLive.phase !== 'done') {
        const log = samples.get(e.key) ?? []
        log.push(e.patch.turnLive)
        samples.set(e.key,log)
      }
    },
  })
  desk = new kit.Desk({ manager, root:subdir('desk'), agents:() => [...needs], folders:() => [dir], emit:e => {
    if (e.type === 'opened') children.set(e.view.key,e.view)
  }, notify:() => {} })
  const wait = async (view,done) => {
    const end = Date.now() + 36000
    while (!done()) {
      const error = view.entries.findLast(e => e.kind === 'error')
      if (error) throw new Error(error.text)
      assert(!view.pending.length, '예상 밖의 승인 요청')
      for (const v of children.values()) {
        const p = v.pending[0]
        if (!p) continue
        throw new Error('예상 밖의 담당자 승인 요청 · ' + JSON.stringify([v.agent,p.toolName,p.input]).slice(0,450))
      }
      if (Date.now() >= end) {
        console.log(JSON.stringify({ events:view.entries.map(e => [e.kind,e.name,e.text?.slice(0,80)]),
          roles:desk.jobs.map(j => [j.agent,j.step?.stage,j.status,j.error?.slice(0,80)]) }))
        throw new Error('타임아웃 · ' + view.state + ' · ' + (view.model ?? '모델 선택 전'))
      }
      await delay(35)
    }
  }
  async function verifyReplay(view,goal,group,build) {
    await manager.closeAll()
    const at = server.calls.length
    let started = 0
    let history
    const fresh = new kit.SessionManager({ env, sdk, agents, usage, turns, delegate:() => { started++ },
      teamMembers:(folder,id) => history.teamMembers(folder,id),
      readGit:async () => ({ isRepo:false,branch:null,changes:[] }), emit:() => {} })
    try {
      history = new kit.Desk({ manager:fresh,root:subdir('desk'),agents:() => [...needs],folders:() => [dir],
        emit:() => {},notify:() => {} })
      const catalog = await fresh.list(dir)
      const meta = catalog.find(c => c.sessionId === view.sessionId && c.agent === view.agent)
      assert(meta,'재시작 후 원래 CLI 목록에서 대화를 찾지 못했습니다.')
      assert(!meta.subagent,'리드를 담당자로 분류했습니다.')
      const workers = history.jobs.filter(j => j.group === group && j.role && j.sessionId)
      assert(workers.length > 0)
      for (const worker of workers)
        assert(catalog.some(m => m.subagent && m.sessionId === worker.sessionId && m.agent === worker.agent),
          '재시작 뒤 담당자 분류가 사라졌습니다. ' + worker.agent)
      const original = await fresh.open(dir,meta.sessionId)
      if (original.agent !== 'claude') {
        await fresh.models(original.key)
        await wait(original,() => original.health?.connection === 'connected')
      }
      const raw = JSON.stringify(original.entries)
      const decisions = original.entries.filter(e => e.decisionId).map(e => e.decisionId)
      const hidden = ['WWG_TEAM_','wwg_ticket','<wwg-library>','WWG 자동 협업 종료'].filter(s => raw.includes(s))
      console.log(JSON.stringify({ replay:original.agent,entries:original.entries.map(e => e.name || e.kind),
        hidden,decisions:decisions.length,questions:original.entries.filter(e => e.kind === 'user').length,
        files:original.checkpoints?.[0]?.count,localRequests:server.calls.length-at }))
      assert(!meta.title.includes('wwg-library') && !meta.title.includes('WWG_TEAM_'))
      assert.equal(started,0,'기록에서 협업을 중복 실행했습니다.')
      assert(!server.calls.slice(at).some(c => c.accepted),'기록에서 새 배정 요청이 발생했습니다.')
      assert.deepEqual(hidden,[])
      assert.deepEqual(original.entries.filter(e => e.kind === 'user').map(e => e.text),[goal,'WWG-QA-SOLO 결과를 한 줄로 정리해 주세요.'])
      assert.deepEqual(decisions,[desk.get(group).team.decisionId])
      if (build) {
        assert.equal(original.checkpoints?.[0]?.count,2)
        const originalTeam = history.get(group)
        assert.equal(originalTeam.team.outcome,'pass')
        assert.equal(originalTeam.team.round,1)
        const mark = original.checkpoints[0]
        const confirm = async message => {
          assert(message.includes('wwg-model.txt') && message.includes('wwg-ui.txt') && !message.includes('untouched.txt'))
          return true
        }
        await fresh.rewind(original.key,mark.id,confirm)
        assert.equal(readFileSync(join(dir,'wwg-model.txt'),'utf8'),'version=1\n')
        await fresh.rewind(original.key,mark.id,confirm)
        assert.equal(readFileSync(join(dir,'wwg-model.txt'),'utf8'),'version=2\nstatus=ready\n')
      }
      const inspected = await history.openTeamMember(workers[0].id)
      assert(inspected.subagent && inspected.agent === workers[0].agent)
      if (inspected.agent !== 'claude') await fresh.models(inspected.key)
      await wait(inspected,() => inspected.health?.connection === 'standby' && inspected.entries.some(e => e.kind === 'assistant'))
      assert(inspected.entries.some(e => e.kind === 'assistant' && e.text === workers[0].answer))
      assert(!JSON.stringify(inspected.entries).includes('<wwg-library>'))
      assert.equal(server.calls.length,at,'기록 재열기 중 모델을 호출했습니다.')
      console.log('재시작 뒤 리드·담당자 분류, 팀 카드, 원본 답변과 복원 지점 확인')
    } finally { await fresh.closeAll() }
  }
  for (const name of tests) {
    const agent = lead(name)
    const view = await manager.open(dir,null,agent)
    console.log('설치본 실행', name)
    await manager.models(view.key)
    console.log(JSON.stringify({ agent,mode:view.permissionMode,choices:view.permissionChoices,imageInput:view.imageInput,room:desk.canDelegate(view,2) }))
    if (isTeam(name)) {
      const build = name.startsWith('build')
      const guarded = name.startsWith('guarded')
      const blocked = name.startsWith('blocked')
      server.setGuardian(name === 'guarded' ? 'allow' : 'deny')
      const native = name.startsWith('native') || guarded || blocked || name === 'readonly' || build
      // guarded에서는 Codex가 기본으로 켠 자동 심사도 별도 응답으로 검사한다.
      if (native && agent === 'codex' && !guarded) await manager.setPermissionMode(view.key,'default')
      const at = server.calls.length
      const route = slot => ({ ...kit.routeRole(view,{},slot),agent:member(name),model:'',effort:'' })
      const choices = { ...kit.DEFAULT_TEAM,overrides:{ front:route('front'),
        ...(build && { build:route('build'),test:route('test') }) } }
      if (build) {
        writeFileSync(join(dir,'wwg-model.txt'),'version=1\n')
        writeFileSync(join(dir,'wwg-ui.txt'),'label=old\n')
        writeFileSync(join(dir,'untouched.txt'),'unrelated\n')
      }
      if (name === 'readonly') writeFileSync(join(dir,'wwg-locked.txt'),'original\n')
      const goal = blocked ? 'WWG-QA-NATIVE WWG-QA-BLOCKED 구현하지 말고 검토만 해 줘.'
        : name === 'readonly' ? 'WWG-QA-NATIVE WWG-QA-READONLY 수정하지 말고 조사만 해 주세요.'
        : build ? 'WWG-QA-BUILD 분류 버전을 2로, 상태와 표시를 ready로 고치고 확인해 주세요.'
        : (native ? 'WWG-QA-NATIVE' : 'WWG-QA-CREW') + ' 두 자료를 비교해 주세요.'
      await manager.send(view.key,goal,[],false,undefined,undefined,choices)
      await wait(view, () => !!view.teamResult || (!view.teamId && view.state === 'idle' && view.entries.some(e => e.kind === 'assistant')))
      if (blocked) {
        const calls = server.calls.slice(at)
        const notes = view.entries.filter(e => e.kind === 'note' && e.text.includes('담당자를 시작하지 않았습니다.'))
        console.log(JSON.stringify({ rejected:agent,notice:notes.length,tools:view.entries.filter(e => e.kind === 'tool').map(e => [e.name,e.isError]) }))
        assert(!view.teamResult && !desk.jobs.some(j => j.key === view.key && j.team))
        assert(!calls.some(c => c.accepted))
        assert.equal(calls.filter(c => c.requested).length,1)
        assert.equal(notes.length,1)
        assert(!JSON.stringify(view.entries).includes('wwg_ticket'))
        // 한 세션에서 다음 요청으로 넘어가도 이전 배정 번호가 재사용되지 않아야 한다.
        for (const [question,multi] of [
          ['이 파일에 있는 함수 이름을 읽어 줘.',false],
          ['WWG-QA-NATIVE WWG-QA-BLOCKED 두 파일의 함수 이름을 각각 읽어 줘.',true],
        ]) {
          const before = server.calls.length
          const offset = view.entries.length
          await manager.send(view.key,question,[],false,undefined,undefined,choices)
          await wait(view, () => !!view.teamResult || (!view.teamId && view.state === 'idle' &&
            view.entries.slice(offset).some(e => e.kind === 'assistant')))
          const requests = server.calls.slice(before)
          const added = view.entries.slice(offset)
          assert(requests.length > 0)
          assert.equal(requests.some(c => c.auto),multi)
          assert.equal(requests.filter(c => c.requested).length,multi ? 1 : 0)
          assert(!requests.some(c => c.accepted))
          assert(!view.teamResult && !desk.jobs.some(j => j.key === view.key && j.team))
          assert.equal(added.filter(e => e.kind === 'note' && e.text.includes('담당자를 시작하지 않았습니다.')).length,multi ? 1 : 0)
          assert(!/wwg_ticket|WWG_TEAM_|<wwg-library>/.test(JSON.stringify(added)))
        }
        console.log(JSON.stringify({lookup:agent,single:'direct',multiple:'write-blocked'}))
        await manager.closeAll()
        continue
      }
      if (name === 'readonly') {
        const calls = server.calls.slice(at)
        console.log(JSON.stringify({ role:calls.map(c => c.operation || c.completed || c.role), denied:calls.some(c => c.writeDenied) }))
        assert.equal(readFileSync(join(dir,'wwg-locked.txt'),'utf8'),'original\n','조사 담당자의 쓰기를 차단하지 못했습니다.')
        assert.equal(calls.filter(c => c.operation === 'locked').length,1)
        assert.equal(calls.filter(c => c.completed === 'write' && c.writeDenied).length,1)
      }
      if (guarded) {
        const calls = server.calls.slice(at)
        console.log(JSON.stringify({ state:view.state,calls:calls.map(c => c.role),
          tools:view.entries.filter(e => e.kind === 'tool').map(e => [e.name,e.isError]) }))
        const review = view.entries.find(e => e.kind === 'tool' && e.name === '팀 배정 심사')
        assert(review && review.isError === (name === 'guarded-deny'))
        assert.deepEqual(review.input,{})
        assert(!JSON.stringify(view.entries).includes('wwg_team_'))
        assert.equal(view.permissionMode,'autoApprove')
        assert(calls.some(c => c.role === (name === 'guarded' ? 'guard-allow' : 'guard-deny')))
        if (name === 'guarded-deny') {
          assert(!view.teamResult && !desk.jobs.some(j => j.key === view.key && j.team))
          assert(!calls.some(c => c.accepted))
          assert(view.entries.some(e => e.kind === 'note' && e.text.includes('담당자를 시작하지 않았습니다.')))
          assert.equal(calls.filter(c => c.requested).length,1)
          await manager.closeAll()
          continue
        }
      }
      if (!view.teamResult) throw new Error('인계 누락 · ' + view.entries.map(e => e.name ?? e.text?.slice(0,60)).join(' / '))
      const group = desk.jobs.find(j => j.key === view.key && j.team)?.id
      const jobs = desk.jobs.filter(j => j.group === group && j.step)
      console.log(JSON.stringify({ status:view.teamResult.status, stages:jobs.map(j => [j.agent,j.step.stage,j.status,j.step.meter?.output]),
        liveSamples:jobs.filter(j => j.role).map(j => samples.get(j.key)?.length ?? 0) }))
      if (build) console.log(JSON.stringify({ calls:server.calls.slice(at).map(c => c.operation || c.completed || c.role),
        decisions:jobs.filter(j => j.step.verdict).map(j => j.step.verdict),checkpoints:view.checkpoints }))
      assert.equal(view.teamResult.status,'done',jobs.find(j => j.error)?.error ?? '팀 판정 오류')
      if (build) {
        assert.deepEqual(jobs.map(j => j.step.stage),['build','build','review','test','fix','review','test','report'])
        const repair = jobs.find(j => j.step.stage === 'fix')
        assert.equal(repair.key,jobs[0].key)
        assert.equal(repair.step.taskId,1)
        assert.equal(new Set(jobs.filter(j => j.step.stage === 'review' || j.step.stage === 'test').map(j => j.key)).size,4)
        assert.deepEqual(jobs.filter(j => j.step.verdict).map(j => j.step.verdict),['fix','pass','pass','pass'])
        assert.equal(readFileSync(join(dir,'wwg-model.txt'),'utf8'),'version=2\nstatus=ready\n')
        assert.equal(readFileSync(join(dir,'wwg-ui.txt'),'utf8'),'label=ready\n')
        assert.equal(readFileSync(join(dir,'untouched.txt'),'utf8'),'unrelated\n')
        assert.equal(server.calls.slice(at).filter(c => c.completed === 'write').length,3)
        assert.equal(server.calls.slice(at).filter(c => c.completed === 'read').length,2)
        const mark = view.checkpoints?.[0]
        assert.equal(mark?.count,2,'팀 변경을 첫 질문에 연결하지 못했습니다.')
        assert.equal(!!mark.team,agent === 'claude')
        assert.equal(mark.id,view.entries.find(e => e.kind === 'user').id)
        const confirm = async message => {
          assert(message.includes('wwg-model.txt') && message.includes('wwg-ui.txt') && !message.includes('untouched.txt'))
          return true
        }
        assert.equal(await manager.rewind(view.key,mark.id,async () => false),null)
        assert.equal(readFileSync(join(dir,'wwg-ui.txt'),'utf8'),'label=ready\n')
        await manager.rewind(view.key,mark.id,confirm)
        assert.equal(view.checkpoints[0].undo,true)
        assert.equal(readFileSync(join(dir,'wwg-model.txt'),'utf8'),'version=1\n')
        assert.equal(readFileSync(join(dir,'wwg-ui.txt'),'utf8'),'label=old\n')
        await manager.rewind(view.key,mark.id,confirm)
        assert.equal(view.checkpoints[0].undo,false)
        assert.equal(readFileSync(join(dir,'wwg-model.txt'),'utf8'),'version=2\nstatus=ready\n')
        assert.equal(readFileSync(join(dir,'wwg-ui.txt'),'utf8'),'label=ready\n')
        assert.equal(readFileSync(join(dir,'untouched.txt'),'utf8'),'unrelated\n')
        console.log('팀 변경 복원 · 실제 파일 2개와 제외 파일, 확인 거절, 복원, 취소 통과')
      } else {
        assert.deepEqual(jobs.map(j => j.step.stage),['inspect','inspect','review','report'])
        assert(jobs.some(j => j.agent === member(name) && j.step.meter?.output === 48))
      }
      assert(jobs.filter(j => j.role).every(j => samples.get(j.key)?.some(m => m.rate > 0)))
      assert(view.entries.some(e => e.kind === 'assistant' && e.text.includes(build ? '분류와 표시를 수정했습니다.' : '조사 요약입니다.')))
      assert(!JSON.stringify(view.entries).includes('WWG_TEAM_'))
      if (native) {
        assert(server.calls.slice(at).some(c => c.accepted), '배정 승인을 받지 못했습니다.')
        assert.equal(view.entries.filter(e => e.decisionId).length,1)
        assert(!JSON.stringify(view.entries).includes('wwg_ticket'))
      }
      const memberJob = jobs.find(j => j.role && j.agent === 'deepseek' && j.answer && j.sessionId && j.step.stage === (build ? 'build' : 'inspect'))
      if (memberJob) {
        const child = children.get(memberJob.key)
        const at = server.calls.length
        const tools = child.entries.filter(e => e.kind === 'tool').length
        manager.unloadWorkers([memberJob.key])
        const kept = !!manager.describe(memberJob.key)
        console.log(JSON.stringify({ cached:child.agent, tools, kept }))
        if (tools) assert(kept,'재생할 수 없는 도구 결과가 있는 담당자를 정리했습니다.')
        else {
          assert(!kept,'담당자의 텍스트가 남아 있지만 정리하지 못했습니다.')
          const worker = await desk.openTeamMember(memberJob.id)
          await wait(worker,() => worker.health?.connection === 'standby')
          assert(worker.entries.some(e => e.kind === 'assistant' && e.text === memberJob.answer))
          assert.equal(server.calls.length,at,'담당자를 다시 열 때 재요청이 발생했습니다.')
        }
      }
      const before = view.entries.length
      await manager.send(view.key,'WWG-QA-SOLO 결과를 한 줄로 정리해 주세요.',[],false,undefined,undefined,choices)
      await wait(view, () => view.state === 'idle' && view.entries.slice(before).some(e => e.kind === 'assistant'))
      assert(view.entries.slice(before).some(e => e.kind === 'assistant' && e.text.includes('로컬에서 받은 응답입니다.')))
      assert.equal(desk.jobs.filter(j => j.key === view.key && j.team).length,1,'다음 차례에 이전 배정이 반복됨')
      await verifyReplay(view,goal,group,build)
      continue
    }
    const batches = [[], [pixel]]
    if (agent === 'deepseek') {
      const large = await sharp({ create:{ width:1650,height:1120,channels:4,background:'#4681a4aa' } }).png({ compressionLevel:0 }).toBuffer()
      assert(large.length > 4 * 1024 * 1024)
      batches.push([pixel, { mediaType:'image/png', data:large.toString('base64') }])
    }
    for (const images of batches) {
      samples.delete(view.key)
      const before = view.entries.length
      const at = server.calls.length
      await manager.send(view.key,'WWG-QA-SOLO ' + (images.length ? '이미지를 확인해 주세요.' : '짧게 답하세요.'),images,false,undefined,undefined,kit.DEFAULT_TEAM)
      await wait(view, () => view.state === 'idle' && view.entries.slice(before).some(e => e.kind === 'assistant'))
      const log = samples.get(view.key) ?? []
      const reported = view.turnUsage?.outputTokens
      console.log(JSON.stringify({ agent,images:images.length,model:view.model,source:view.turnLive?.source,samples:log.length,
        rates:log.filter(m => m.rate > 0).length,reported,final:view.turnLive?.outputTokens,average:view.turnLive?.average }))
      assert(server.calls.slice(at).some(c => c.count === images.length && c.auto === !images.length), '이미지 개수 또는 협업 설정 불일치')
      assert(view.entries.slice(before).some(e => e.kind === 'assistant' && e.text.includes(images.length ? '이미지 수신.' : '로컬에서 받은 응답입니다.')))
      assert(log.some(m => m.rate > 0), '실시간 속도 없음')
      assert.equal(reported ?? view.turnLive?.outputTokens,48)
    }
    if (name === 'codex') await verifyCodexHistory({ root, dir, kit, env, manager, index, view, adapter:binary('codex-acp'), wait })
  }
}
try {
  await main()
} catch (error) {
  console.error(String(error?.message ?? error).replaceAll(ticket,'[local]').slice(-850))
  process.exitCode = 1
} finally {
  console.log(JSON.stringify({ localCalls:server?.calls.length, images:server?.calls.filter(c => c.image).length }))
  await manager?.closeAll()
  server?.close()
  rmSync(root,{ recursive:true,force:true,maxRetries:5,retryDelay:120 })
  rmSync(outDir,{ recursive:true,force:true })
}
