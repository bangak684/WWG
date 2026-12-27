import { randomBytes } from 'node:crypto'
import { afterEach, expect, test } from 'vitest'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { constants, zstdCompressSync } from 'node:zlib'
import { dshUsage } from './dsh-usage'
import { createUsageStore } from './usage'
import { dayKey } from '../shared/usage'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive:true, force:true }) })

function fixture() {
  const root = mkdtempSync(join(tmpdir(),'wwg-dsh-test-'))
  roots.push(root)
  const sessionId = '01234567-0123-0123-0123-012345678901'
  const dir = '/project'
  const folder = join(root,'group',sessionId)
  mkdirSync(folder,{recursive:true})
  const file = join(folder,'session.v4.jsonl.zstd')
  const db = join(root,'usage.json')
  const registered = () => [{agent:'deepseek',sessionId,dir,title:'test',lastModified:0}]
  const meter = () => dshUsage(root,createUsageStore(db),registered)
  const now = new Date(2026,9,3,1).getTime()
  const frame = (e:unknown) => zstdCompressSync(JSON.stringify(e)+'\n')
  const header = frame({type:'session', id:sessionId, cwd:dir})
  const message = (seq:number,time=now,provider='opencode-go') => frame({type:'assistant/message',seq,time,data:{
    turn:1,usage:{inputTokens:12,cacheReadTokens:7,outputTokens:3,totalTokens:22},message:{source:{provider}},
  }})
  return {root,sessionId,db,file,now,meter,frame,header,message}
}

test('dsh는 기록별 날짜를 사용하고 중복 이벤트, 다시 읽기, 재시작, 잘린 마지막 프레임을 처리한다', async () => {
  const {file,now,meter,header,message}=fixture()
  const before = now - 5*3600_000
  const next = message(3,now,'wwg-coralbricks')
  writeFileSync(file,Buffer.concat([header,message(1,before),message(1,before),message(2),next.subarray(0,6)]))
  const d = meter()
  const first = await d.report(now)
  expect(first.incomplete).toBe(1)
  expect(first.days?.map(r => [r.id,r.total.inputTokens])).toEqual([[dayKey(now),19],[dayKey(before),19]])
  appendFileSync(file,next.subarray(6))
  const report = await d.report(now)
  expect(report.incomplete).toBe(0)
  expect(report.sessions?.[0].total).toEqual({costUsd:null,inputTokens:57,outputTokens:9})
  expect(report.providers.map(p=>p.id)).toContain('deepseek/coral')
  expect(await d.report(now)).toEqual(report)
  expect(await meter().report(now)).toEqual(report)
})

test('사용량 파일을 이전 시점으로 복구하면 변경 없는 기록과 추가된 기록 모두 누락 없이 다시 센다', async () => {
  const { file, meter, header, message, now, db, sessionId } = fixture()
  const d = meter()
  writeFileSync(file,Buffer.concat([header,message(1)]))
  await d.report(now)
  const before = readFileSync(db)
  appendFileSync(file,message(2))
  expect((await d.session(sessionId)).total?.inputTokens).toBe(38)
  writeFileSync(db,before)
  expect((await d.report(now)).folders[0]?.today.inputTokens).toBe(38)
  writeFileSync(db,before)
  appendFileSync(file,message(3))
  expect((await d.session(sessionId)).total?.inputTokens).toBe(57)
  expect((await d.report(now)).folders[0]?.today.inputTokens).toBe(57)
  expect((await meter().report(now)).folders[0]?.today.inputTokens).toBe(57)
})

test('손상된 사용량 파일을 빈 정상 파일로 복구해도 압축 기록 커서를 잃지 않는다', async () => {
  const { file, meter, header, message, now, db, sessionId } = fixture()
  const d = meter()
  writeFileSync(file,Buffer.concat([header,message(1)]))
  await d.report(now)
  writeFileSync(db,'{')
  expect((await d.report(now)).incomplete).toBe(1)
  expect(readFileSync(db,'utf8')).toBe('{')
  writeFileSync(db,'{}')
  expect((await d.session(sessionId)).total?.inputTokens).toBe(19)
  expect((await d.report(now)).incomplete).toBe(0)
  expect((await d.report(now)).folders[0]?.today.inputTokens).toBe(19)
})

test('프레임 본문이 먼저 풀려도 체크섬까지 쓰일 때만 사용량과 읽은 위치를 저장한다', async () => {
  const { file, meter, header, message, now } = fixture()
  const body = JSON.stringify({ type:'assistant/message',seq:1,time:now,data:{ turn:1, usage:{ inputTokens:11, outputTokens:4 } } })
  const next = zstdCompressSync(body + '\n', { params:{ [constants.ZSTD_c_checksumFlag]:1 } })
  writeFileSync(file,Buffer.concat([header,next.subarray(0,-1)]))
  const d = meter()
  const partial = await d.report(now)
  expect(partial.incomplete).toBe(1)
  expect(partial.sessions?.[0].total).toBeNull()
  appendFileSync(file,Buffer.concat([next.subarray(-1),message(2)]))
  const complete = await d.report(now)
  expect(complete.incomplete).toBe(0)
  expect(complete.sessions?.[0].total).toMatchObject({ inputTokens:30, outputTokens:7 })
})

test('읽기 버퍼보다 큰 단일 이미지 프레임 뒤에도 사용량을 읽고 이어서 집계한다', async () => {
  const { file, meter, header, message, frame, now, sessionId } = fixture()
  const large = frame({ type:'tool/result', data:{ bytes:randomBytes(8 * 1024 * 1024 + 1024).toString('base64') } })
  expect(large.length).toBeGreaterThan(8 * 1024 * 1024)
  writeFileSync(file,header)
  appendFileSync(file,large)
  appendFileSync(file,message(1))
  const d = meter()
  expect((await d.report(now)).incomplete).toBe(0)
  appendFileSync(file,message(2))
  expect((await d.session(sessionId,2)).total).toMatchObject({ inputTokens:38, outputTokens:6 })
})

test('다른 폴더의 헤더는 거부하고 기존 ACP 기록과 원본 사용량을 중복해서 세지 않는다', async () => {
  const {file,db,sessionId,now,meter,frame,header,message}=fixture()
  writeFileSync(file,Buffer.concat([frame({type:'session',id:sessionId,cwd:'/other'}),message(1)]))
  expect((await meter().report(now)).sessions?.[0].total).toBeNull()
  createUsageStore(db).record({sessionId,now,provider:'deepseek',fresh:true,workspace:'/project',total:{costUsd:0,inputTokens:50,outputTokens:9}})
  writeFileSync(file,Buffer.concat([header,message(1)]))
  expect((await meter().report(now)).folders[0].today.inputTokens).toBe(50)
})

test('서로 다른 대화가 한 압축 프레임에 섞이면 그 프레임 앞부분도 합계나 커서에 넣지 않는다', async () => {
  const { file, sessionId, now, meter, header, message } = fixture()
  const mixed = zstdCompressSync([
    { type:'assistant/message',seq:99,time:now,data:{ turn:1, usage:{ inputTokens:111, outputTokens:90 } } },
    { type:'session',id:sessionId,cwd:'/other' },
  ].map(e => JSON.stringify(e)).join('\n'))
  writeFileSync(file,Buffer.concat([header, message(1), mixed]))
  const d = meter()
  const first = await d.report(now)
  expect(first.incomplete).toBe(1)
  expect(first.sessions?.[0].total).toMatchObject({ inputTokens:19, outputTokens:3 })
  writeFileSync(file,Buffer.concat([header, message(1), message(2)]))
  const next = await d.session(sessionId,2)
  expect(next.total).toMatchObject({ inputTokens:38, outputTokens:6 })
  expect(next.last).toEqual(next.total)
  expect((await d.report(now)).incomplete).toBe(0)
})

test('하네스가 최종 프레임을 늦게 저장해도 해당 세션만 재확인하고 중복 집계하지 않는다', async () => {
  const { file, sessionId, now, meter, header, message, frame } = fixture()
  const attempt = frame({ type: 'assistant/attempt', seq: 2, time: now, data: { turn: 1, stream: [
    { type: 'chunk', chunk: { type: 'usage', usage: { inputTokens: 7, outputTokens: 1 } } },
    { type: 'chunk', chunk: { type: 'usage', usage: { inputTokens: 9, outputTokens: 2 } } },
  ] } })
  writeFileSync(file, Buffer.concat([header, message(1), attempt]))
  const d = meter()
  const first = await d.session(sessionId)
  expect(first.total).toMatchObject({ inputTokens: 28, outputTokens: 5 })
  setTimeout(() => appendFileSync(file, message(3)), 30)
  const [next, same] = await Promise.all([d.session(sessionId, 3), d.session(sessionId, 3)])
  expect(next).toEqual(same)
  expect(next.total).toMatchObject({ inputTokens: 47, outputTokens: 8 })
  expect((await d.report(now)).days![0].total).toEqual(next.total)
})

test('기존 ACP 합계는 저장하되 하네스가 새 사용량을 보고한 것으로 돌려주지 않는다', async () => {
  const { file, db, sessionId, now, meter, header, message } = fixture()
  const total = { costUsd:null, inputTokens:50, outputTokens:9 }
  createUsageStore(db).record({ sessionId, now, provider:'deepseek', fresh:true, workspace:'/project', total })
  const d = meter()
  expect(await d.session(sessionId)).toEqual({ total:null })
  writeFileSync(file, Buffer.concat([header,message(1)]))
  expect(await d.session(sessionId)).toEqual({ total:null })
  expect((await d.report(now)).sessions?.[0].total).toEqual(total)
})

test('손상된 최종 사용량은 같은 시도의 마지막 유효한 스트림으로 복구하고 차례 번호 없는 메시지를 합치지 않는다', async () => {
  const { file, sessionId, now, meter, frame, header } = fixture()
  const chunk = (outputTokens:number) => ({ type:'chunk', chunk:{ type:'usage', usage:{ inputTokens:8, outputTokens } } })
  const step = (seq:number) => frame({ type:'assistant/attempt', seq, time:now, data:{
    usage:{ inputTokens:-1 }, stream:[chunk(1), chunk(2), chunk(-1)],
  } })
  writeFileSync(file, Buffer.concat([header,step(1),step(2)]))
  const d = meter()
  const result = await d.session(sessionId)
  expect(result.total).toMatchObject({ inputTokens:16, outputTokens:4 })
  expect(result.last).toMatchObject({ inputTokens:8, outputTokens:2 })
  expect((await d.session(sessionId, 3)).last).toBeUndefined()
  expect((await d.report(now)).folders[0].today).toEqual(result.total)
})

test('마지막 합계가 빈 값이면 같은 시도의 마지막 유효한 사용량을 보존하고 사용량 없는 단계로 집계를 시작하지 않는다', async () => {
  const { file, sessionId, now, meter, frame, header } = fixture()
  const empty = { inputTokens:0,outputTokens:0,totalTokens:0 }
  const chunk = (usage:unknown) => ({type:'chunk',chunk:{type:'usage',usage}})
  const attempt = (seq:number, stream:unknown[]) => frame({ type:'assistant/attempt', seq,time:now,data:{usage:empty,stream} })
  writeFileSync(file, Buffer.concat([header, attempt(1,[chunk(empty)])]))
  const d = meter()
  expect((await d.session(sessionId)).total).toBeNull()
  appendFileSync(file,attempt(2,[chunk({inputTokens:12,outputTokens:3}),chunk({inputTokens:14,outputTokens:5}),chunk(empty)]))
  const result = await d.session(sessionId,2)
  expect(result.total).toMatchObject({ inputTokens:14,outputTokens:5 })
  expect(result.last).toEqual(result.total)
  expect((await d.report(now)).folders[0].today).toEqual(result.total)
})

test('하네스가 세션을 다른 그룹으로 옮기면 새 파일에서 같은 기록을 찾고 추가 사용량만 센다', async () => {
  const { root, file, sessionId, now, meter, header, message } = fixture()
  writeFileSync(file, Buffer.concat([header,message(1)]))
  const d = meter()
  expect((await d.session(sessionId)).total?.outputTokens).toBe(3)
  renameSync(join(root,'group'),join(root,'moved'))
  appendFileSync(join(root,'moved',sessionId,'session.v4.jsonl.zstd'),message(2))
  const next = await d.session(sessionId,2)
  expect(next.total?.outputTokens).toBe(6)
  expect((await d.report(now)).providers[0].today).toEqual(next.total)
})

test('압축 기록에서 같은 차례의 추론·캐시 세부값만 합치고 다음 차례에는 넘기지 않는다', async () => {
  const { file, sessionId, now, meter, frame, header } = fixture()
  const message = (seq:number, turn:number) => frame({ type:'assistant/message', seq, time:now, data:{
    turn, usage:{ inputTokens:12, cacheReadTokens:7, outputTokens:3, totalTokens:22, reasoningTokens:2 },
  } })
  writeFileSync(file,Buffer.concat([header,message(1,1),message(2,1)]))
  const d = meter()
  expect(await d.session(sessionId,2)).toMatchObject({
    turnUsage:{ inputTokens:38, outputTokens:6, totalTokens:44, cachedTokens:14, thoughtTokens:4 },
  })
  appendFileSync(file,message(3,2))
  expect(await d.session(sessionId,3)).toMatchObject({
    turnUsage:{ inputTokens:19, outputTokens:3, totalTokens:22, cachedTokens:7, thoughtTokens:2 },
    total:{ inputTokens:57, outputTokens:9 },
  })
  expect(await d.session(sessionId,2)).not.toHaveProperty('turnUsage')
})
