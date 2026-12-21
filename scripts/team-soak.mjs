// npm run test:teams -- [반복 횟수] [간격 초] [요청 글자 수].
// 임시 작업 폴더에서 ACP 모의 자식, 로컬 MCP, 실제 세션·작업·화면 상태 처리를 함께 실행한다.
import assert from 'node:assert/strict'
import fs, { copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import http from 'node:http'
import { syncBuiltinESMExports } from 'node:module'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { build } from 'vite'

const rounds = Number(process.argv[2] ?? 16)
const interval = Number(process.argv[3] ?? 0)
const padding = Number(process.argv[4] ?? 400)
assert(Number.isInteger(rounds) && rounds >= 1 && rounds <= 5000)
assert(Number.isFinite(interval) && interval >= 0 && interval <= 600)
assert(Number.isInteger(padding) && padding >= 0 && padding <= 12000)
mkdirSync('release',{ recursive:true })
const root = mkdtempSync(resolve('release/qa-team-'))
const dir = mkdtempSync(join(tmpdir(),'wwg-team-project-')), deskDir = join(root,'desk')
const fixture = join(root,'fake-acp.mjs')
const outDir = join(root,'out')
const active = name => process.getActiveResourcesInfo().filter(r => r === name).length
const children = () => active('ProcessWrap')
// unref 상태인 서버는 getActiveResourcesInfo에 포함되지 않는다.
const createServer = http.createServer
const openPorts = new Set()
http.createServer = (...args) => {
  const server = createServer(...args)
  server.on('listening',() => openPorts.add(server))
  server.on('close',() => openPorts.delete(server))
  return server
}
const servers = () => openPorts.size
const size = path => {
  try {
    if (statSync(path).isDirectory()) return fs.readdirSync(path).reduce((n,d) => n + size(join(path,d)),0)
    return statSync(path).size
  } catch { return 0 }
}
const write = fs.writeFileSync
let writes = 0, bytes = 0, storedMs = 0
// 측정 범위는 이 프로세스가 만든 임시 작업 이력에 한정한다.
fs.writeFileSync = (file,data,...args) => {
  if (typeof file !== 'string' || !file.startsWith(deskDir + '/')) return write(file,data,...args)
  const start = performance.now()
  const value = write(file,data,...args)
  storedMs += performance.now() - start
  writes++
  bytes += Buffer.byteLength(data)
  return value
}
syncBuiltinESMExports()

const until = async (done,label) => {
  const end = Date.now() + 15000
  while (!done()) {
    assert(Date.now() < end,label)
    await delay(12)
  }
}
const percentile = (samples,fraction) => [...samples].sort((a,b) => a-b)[Math.max(0,Math.ceil(samples.length*fraction)-1)]
const start = Date.now()
async function main() {
  copyFileSync(resolve('src/main/fixtures/fake-acp.mjs'),fixture)
  await build({ configFile:false,logLevel:'warn',build:{ ssr:'scripts/soak-entry.ts',outDir,minify:false } })
  const kit = await import(pathToFileURL(join(outDir,'soak-entry.js')).href)
  const baseline = { procs:children(), ports:servers() }
  const times = []
  let manager,desk,view,events = 0,notify = 0,success = 0,inspections = 0,canceled = 0,denied = 0,approved = 0,tools = 0,reconnects = 0
  let state = kit.initialState
  let retained, first, unloaded = 0, reopened = 0
  let listSignals = 0, listReads = 0, deskReads = 0, lastSnapshot = 0, lastList = 0, lastDesk = 0
  const errors = []
  const lists = kit.batchedReads(80,async dir => {
    const token = listSignals
    await manager.list(dir)
    return token
  },token => { listReads++; lastList = token },e => errors.push(e))
  const snapshots = kit.batchedReads(16,async () => ({ token:notify,snapshot:structuredClone(kit.recentJobs(desk.jobs)) }),({ token,snapshot }) => {
    deskReads++
    lastDesk = token
    lastSnapshot = snapshot.jobs.filter(j => j.team).length + (snapshot.earlier?.length ?? 0)
  },e => errors.push(e))
  const bus = kit.rendererEvents(e => {
    events++
    const active = state.views[e.key]
    if (active && e.type === 'patch' && e.patch.state === 'idle') {
      listSignals++
      lists.request(active.workspace ?? active.dir)
    }
    state = kit.reducer(state,{ type:'event',event:structuredClone(e) })
  })
  const index = kit.createSessionIndex(join(root,'sessions.json'))
  const usage = kit.createUsageStore(join(root,'usage.json'))
  const agents = Object.fromEntries(['codex','worker'].map(id => [id,kit.acpSdk({
    id,name:'Local '+id,command:process.execPath,args:[fixture,'','team','native'],
  },index)]))
  const createDesk = () => new kit.Desk({
    root:deskDir,manager,agents:() => Object.keys(agents),folders:() => [dir],notify:() => { notify++; snapshots.request() },emit:bus.send,
  })
  const log = stage => {
    global.gc?.()
    const mem = process.memoryUsage()
    console.log(JSON.stringify({ stage, elapsedSec:Math.round((Date.now()-start)/1000),
      round:times.length,success,inspections,canceled,denied,approved,tools,reconnects,
      medianMs:percentile(times,0.5),p95Ms:percentile(times,0.95),lastMs:times.at(-1),
      views:Object.keys(state.views).length,unloaded,reopened,jobs:desk.jobs.length,events,notify,deskReads,listSignals,listReads,
      children:children()-baseline.procs,servers:servers()-baseline.ports,
      writes, writtenKiB:Math.round(bytes/1024), storedKiB:Math.round(size(deskDir)/1024), writeMs:Math.round(storedMs),
      heapMiB:+(mem.heapUsed/1048576).toFixed(2),rssMiB:+(mem.rss/1048576).toFixed(2) }))
  }
  try {
    manager = new kit.SessionManager({
      sdk:{},agents,usage,env:{ HOME:root,PATH:process.env.PATH },readGit:async () => ({ isRepo:false,branch:null,changes:[] }),
      emit:event => { desk?.observe(event); bus.send(event) },
      turnEnded:(key,error) => desk.result(key,error),canDelegate:(v,n) => desk.canDelegate(v,n),
      delegate:(input,d) => desk.collaborate({ type:'team',...input },d),cancelTeam:id => desk.cooperation.cancel(id),
    })
    desk = createDesk()
    view = await manager.open(dir,null,'codex')
    state = kit.reducer(state,{ type:'opened',view:structuredClone(view) })
    state = kit.reducer(state,{ type:'select',key:view.key })
    await manager.models(view.key)
    const settings = { ...kit.DEFAULT_TEAM, overrides:{ front:{ ...kit.routeRole(view,{},'front'),agent:'worker',model:'',effort:'' } } }
    const send = text => manager.send(view.key,text,[],false,undefined,undefined,settings)
    for (let i = 0; i < rounds; ++i) {
      const t = Date.now()
      const native = i % 3 !== 1
      const cancel = i % 12 === 9, reject = i % 12 === 6, approve = i % 6 === 2
      const inspect = !cancel && !reject && !approve && i % 2 === 1
      const action = inspect ? '쓰기 요청 조사' : cancel ? '천천히' : approve || reject ? '승인' : '화면과 동작'
      const text = (native ? '도구로 ' : '') + action + ' 분담 ' + i + ' ' + '일'.repeat(padding)
      const next = '다음 질문 ' + i
      const before = view.entries.length
      if (i % 20 === 15) {
        const id = view.sessionId
        await manager.reconnect(view.key)
        assert.equal(view.sessionId,id)
        assert.equal(view.entries.length,before)
        reconnects++
      }
      await send(text)
      await send(next)
      await until(() => !!view.teamId || view.state === 'error' || !!view.outbox?.paused || view.entries.length >= before + 4,'협업 시작 누락')
      const job = desk.jobs.find(j => j.team && j.key === view.key)
      assert(job && job.prompt === text.trim(),'배정되지 않음 · ' + JSON.stringify(view.entries.slice(before)).slice(-230))
      const id = job.id
      const steps = () => desk.jobs.filter(j => j.step && j.group === id)
      if (native) {
        assert(view.entries.slice(before).some(e => e.kind === 'tool' && e.decisionId === job.team.decisionId),'도구로 배정되지 않음')
        tools++
      }
      if (cancel) {
        await until(() => steps().filter(j => j.status === 'running').length === 2,'동시 작업 없음')
        await manager.interrupt(view.key)
        canceled++
      } else if (approve || reject) {
        await until(() => steps().some(j => j.status === 'waiting'),'승인 누락')
        const child = steps().find(j => j.status === 'waiting')
        await manager.answer(child.key,'t1',{ kind:reject ? 'deny' : 'allow' })
        if (reject) denied++
        else approved++
      }
      if (cancel || reject) {
        await until(() => !!view.outbox?.paused && !view.teamId,'중단 후 대기열 보존 실패')
        assert.equal(job.status,cancel ? 'canceled' : 'failed')
        assert(!steps().some(j => j.step.stage === 'report'))
        assert.equal(view.outbox.items.length,1)
        await manager.followup(view.key,view.outbox.items[0].id,'resume')
      }
      await until(() => (!view.teamId && !view.outbox && view.state === 'idle') || !!view.outbox?.paused,'대기열 미완료')
      assert(!view.outbox?.paused,'round ' + i + ' · ' + job.status + ' · ' + job.error + ' · ' + steps().map(j => j.step.stage + '-' + j.status + '-' + (j.error || j.answer).slice(0,48)).join(', '))
      assert.equal(view.entries.at(-1)?.text,'바로 답변 · ' + next)
      if (!cancel && !reject) {
        success++
        if (inspect) inspections++
        assert.equal(job.status,'done')
        assert.equal(job.team.outcome,'pass')
        assert.equal(job.answer,'팀 결과 정리 완료')
        assert.equal(steps().length,inspect ? 4 : 5)
        assert(steps().every(j => j.status === 'done' && j.step.meter?.output === 24))
        assert(steps().some(j => j.agent === 'worker'))
      }
      assert.equal(desk.active,0)
      bus.flush()
      assert.equal(state.selected,view.key)
      const ui = state.views[view.key]
      assert.deepEqual(ui.entries.slice(before),view.entries.slice(before))
      assert.equal(ui.streamingText,'')
      assert(!JSON.stringify(ui.entries.slice(before)).includes('WWG_TEAM_'))
      await until(() => children() <= baseline.procs + 1 && servers() <= baseline.ports + 1,'담당자 연결 누적')
      assert.equal(servers(),baseline.ports + 1,'활성 리드의 배정 연결이 사라졌습니다.')
      if (!first && !cancel && !reject) {
        first = steps().find(j => j.step.stage === 'build')
        retained = steps().find(j => j.step.stage === 'build' && j.key !== first?.key)
      }
      const stale = kit.workerCacheOverflow(state.views,v => v.key === retained?.key)
      if (stale.length) {
        manager.unloadWorkers(stale)
        bus.flush()
        for (const key of stale) assert(!state.views[key],'과거 담당자 화면이 계속 남아 있습니다.')
        unloaded += stale.length
      }
      assert(state.views[retained.key],'보고 있는 담당자 화면을 정리했습니다.')
      assert(state.views[view.key])
      times.push(Date.now()-t)
      if (i===0 || (i+1)%10===0) log('running')
      if (interval && i + 1 < rounds) await delay(interval*1000)
    }
    if (rounds > 8) {
      assert(unloaded > 0)
      assert(!state.views[first.key])
      assert(manager.knows(first.sessionId))
      const restored = await desk.openTeamMember(first.id)
      state = kit.reducer(state,{ type:'opened',view:structuredClone(restored) })
      await manager.models(restored.key)
      await until(() => restored.entries.some(e => e.kind === 'assistant' && e.text === first.answer),'과거 담당자 응답을 다시 열 수 없습니다.')
      assert(restored.subagent)
      assert.equal(restored.agent,first.agent)
      assert.equal(restored.sessionId,first.sessionId)
      assert(!JSON.stringify(restored.entries).includes('<wwg-library>'))
      reopened++
    }
    await until(() => errors.length || (lastSnapshot === rounds && lastDesk === notify && lastList === listSignals),
      '작업 목록의 마지막 갱신을 놓쳤습니다.')
    if (errors.length) throw errors[0]
    assert(deskReads <= notify && listReads <= listSignals)
    const reloaded = createDesk()
    assert.deepEqual(reloaded.jobs.map(j => [j.id,j.status,j.sessionId,j.answer]),desk.jobs.map(j => [j.id,j.status,j.sessionId,j.answer]))
    assert.equal(reloaded.jobs.filter(j => j.team).length,rounds)
    const snapshot = kit.recentJobs(reloaded.jobs)
    assert.equal(snapshot.jobs.filter(j => j.team).length + (snapshot.earlier?.length ?? 0),rounds)
    if (rounds > 24) {
      const summary = snapshot.earlier.find(item => item.id === first.group)
      assert.equal(summary?.output,'담당자 출력 96 토큰')
      for (const record of snapshot.earlier.filter(r => r.status === 'done')) {
        const inspect = record.summary === '조사·교차 검토 완료'
        assert.equal(record.output,inspect ? '담당자 출력 72 토큰' : '담당자 출력 96 토큰')
      }
      assert(!snapshot.jobs.some(j => j.group === first.group))
    }
    assert(index.registered().some(s => s.sessionId === view.sessionId && !s.subagent))
  } finally {
    lists.clear()
    snapshots.clear()
    await manager?.closeAll()
    bus.flush()
  }
  await until(() => children() <= baseline.procs && servers() <= baseline.ports,'종료 후 열린 연결')
  log('passed')
}

try { await main() } finally {
  fs.writeFileSync = write
  http.createServer = createServer
  syncBuiltinESMExports()
  rmSync(dir,{ recursive:true,force:true,maxRetries:3 })
  rmSync(root,{ recursive:true,force:true,maxRetries:3 })
}
