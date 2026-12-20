import { expect, test } from 'vitest'
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { dshUsage } from './dsh-usage'
import { createUsageStore } from './usage'
import { dayKey } from '../shared/usage'

function fixture() {
  const root = mkdtempSync(join(tmpdir(),'wwg-dsh-test-'))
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
  return {sessionId,db,file,now,meter,frame,header,message}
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

test('다른 폴더의 헤더는 거부하고 기존 ACP 기록과 원본 사용량을 중복해서 세지 않는다', async () => {
  const {file,db,sessionId,now,meter,frame,header,message}=fixture()
  writeFileSync(file,Buffer.concat([frame({type:'session',id:sessionId,cwd:'/other'}),message(1)]))
  expect((await meter().report(now)).sessions?.[0].total).toBeNull()
  createUsageStore(db).record({sessionId,now,provider:'deepseek',fresh:true,workspace:'/project',total:{costUsd:0,inputTokens:50,outputTokens:9}})
  writeFileSync(file,Buffer.concat([header,message(1)]))
  expect((await meter().report(now)).folders[0].today.inputTokens).toBe(50)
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
