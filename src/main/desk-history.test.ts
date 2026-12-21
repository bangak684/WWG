import { afterEach, expect, test } from 'vitest'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Job } from '../shared/desk'
import { DeskHistory, recentJobs } from './desk-history'

const roots: string[] = []
function make() {
  const dir = mkdtempSync(join(tmpdir(),'wwg-history-'))
  roots.push(dir)
  const history = new DeskHistory(dir)
  const main = join(dir,'tasks.json')
  const file = (j: Job) => join(dir,'teams',j.id + '.json')
  return { dir,history,main,file }
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root,{ recursive:true,force:true }) })

const group = (created: number) => {
  const id = randomUUID()
  const root: Job = { id, group:id, prompt:'작업 요청 ' + id, agent:'codex', dir:'/tmp', source:'app', created,
    updated:created+500,status:'done', files:[],artifacts:[],updates:[], answer:'결과 ' + id,error:'',
    model:'',effort:'',environment:'',worktree:false,sessionId:randomUUID(),
    team:{ stage:'report', round:0,limit:1,outcome:'pass',decisionId:id.replaceAll('-','').slice(0,16),board:{ parallel:2, tasks:[] } } }
  const child = { ...root, id:randomUUID(),sessionId:randomUUID(),created:created+20,team:undefined,
    step:{ stage:'build' as const,round:0,taskId:1,meter:{output:94} }, answer:'담당자 근거' }
  return [root,child]
}

test('동시 팀과 기존 파일의 순서를 보존하고 변경한 한 팀의 파일만 갱신한다', () => {
  const { dir,history,main,file } = make()
  const [old] = group(2)
  delete old.team
  const event = { id:randomUUID(), task_id:old.id, kind:'answer',text:'기존 답변' }
  const original = { jobs:[old],events:[event],compat:'유지' }
  writeFileSync(main,JSON.stringify(original))
  const data = history.load()
  const [a,worker] = group(3)
  data.jobs.unshift(a)
  history.save(data,a,true)
  const [b] = group(3)
  data.jobs.unshift(b)
  history.save(data,b,true)
  const frozen = readFileSync(file(b),'utf8')
  data.jobs.splice(2,0,worker)
  history.save(data,worker,true)
  expect(readFileSync(file(b),'utf8')).toBe(frozen)
  expect(readFileSync(file(a),'utf8').split(a.prompt)).toHaveLength(2)
  const [c] = group(4)
  delete c.team
  data.jobs.unshift(c)
  history.save(data,c)
  const saved = JSON.parse(readFileSync(main,'utf8'))
  expect(saved).toEqual({ ...original, jobs:[c,old] })
  expect(new DeskHistory(dir).load()).toEqual(data)
  data.jobs = data.jobs.filter(j => j.id !== worker.id)
  history.save(data,worker)
  expect(new DeskHistory(dir).load().jobs).toEqual([c,b,a,old])
  data.jobs = data.jobs.filter(j => j.id !== a.id)
  history.save(data,a)
  expect(existsSync(file(a))).toBe(false)
  expect(new DeskHistory(dir).load().jobs).toEqual([c,b,old])
})

test('부분 저장과 잘못된 묶음, 중복 및 다른 폴더의 이름은 정상 기록에서 제외한다', () => {
  const { dir,history,main,file } = make()
  const [saved] = group(1)
  writeFileSync(main,JSON.stringify({ jobs:[saved],events:[] }))
  mkdirSync(join(dir,'teams'))
  writeFileSync(file(saved),JSON.stringify({ version:1,order:1,jobs:[saved] }))
  const [corrupt] = group(2)
  writeFileSync(file(corrupt),'{')
  const [stray] = group(3)
  writeFileSync(file(stray),JSON.stringify({ version:1,order:2,jobs:[stray,corrupt] }))
  const [temp] = group(4)
  writeFileSync(file(temp)+'.tmp',JSON.stringify({ version:1,order:3,jobs:[temp] }))
  const data = history.load()
  expect(data.jobs).toEqual([saved])
  expect(() => history.save(data,{ ...saved,group:'../outside' },true)).toThrow()
})

test('100행 경계에서 팀을 자르지 않고 실행 중인 묶음은 유지하며 과거 답변은 요청할 때만 보낸다', () => {
  const active = group(1)
  active[0].status = 'waiting'
  const hidden = group(2)
  hidden[1].role = 'worker'
  const edge = group(3)
  const recent = Array.from({ length:99 },(_,i) => group(i+4)[0])
  const snapshot = recentJobs([...recent,...edge,...hidden,...active])
  expect(snapshot.jobs).toEqual([...recent,...edge,...active])
  expect(snapshot.earlier).toMatchObject([{ id:hidden[0].id, summary:'검토·테스트 통과', output:'담당자 출력 94 토큰' }])
  expect(JSON.stringify(snapshot.earlier)).not.toContain(hidden[0].prompt)
  expect(JSON.stringify(snapshot.earlier)).not.toContain(hidden[1].answer)
})

test('과거 팀 하나의 범위나 세션이 손상되어도 다른 팀은 그대로 열 수 있다',() => {
  const { dir,history,file } = make()
  mkdirSync(join(dir,'teams'))
  const [a,member] = group(1)
  writeFileSync(file(a),JSON.stringify({ version:1,order:1,jobs:[a,member] }))
  const [b] = group(2)
  const [c,other] = group(3)
  const [d] = group(4)
  const broken = { ...b,team:{ ...b.team,board:{ tasks:[{ id:1,scope:null }] } } }
  writeFileSync(file(b),JSON.stringify({ version:1,order:2,jobs:[broken] }))
  writeFileSync(file(c),JSON.stringify({ version:1,order:3,jobs:[c,{ ...other,dir:'/other' }] }))
  writeFileSync(file(d),JSON.stringify({ version:1,order:4,jobs:[{ ...d,answer:{} }] }))
  expect(history.load().jobs).toEqual([a,member])
})
