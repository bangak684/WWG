import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, expect, test, vi } from 'vitest'
import type { Entry } from '../shared/types'
import { recoverDshPicture } from './dsh-pictures'
import { dshUsage } from './dsh-usage'
import { createUsageStore } from './usage'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAAAA1BMVEVqWs7esilFAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAGUlEQVRIie3BgQAAAADDoPlT3+AEVQEA0DEJMAAByFz+gAAAAABJRU5ErkJggg==', 'base64')
const data = 'data:image/png;base64,' + png.toString('base64')
const roots: string[] = []
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }) })

const user: Entry = { kind: 'user', id: 'q', text: '그림' }
const reply: Entry = { kind: 'assistant', id: 'answer', text: '결과' }
const pic = (id: string, picture: string, pictureFallbacks?: string[]): Entry =>
  ({ kind: 'assistant', id: 'picture:' + id + ':1', text: '', picture, pictureFallbacks })

function setup(entries: Entry[]) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'wwg-dsh-image-')))
  roots.push(home)
  const dir = join(home, 'workspace')
  mkdirSync(join(dir, 'out'), { recursive: true })
  const sessionId = '01234567-0123-0123-0123-012345678901'
  const view = { agent: 'deepseek', dir, sessionId, entries }
  const cached = vi.fn(async () => ({ problem: 'expired' as const }))
  const sessions = join(home, 'sessions')
  const file = join(sessions, 'group', sessionId, 'session.v4.jsonl.zstd')
  mkdirSync(dirname(file), { recursive: true })
  const record = (...rows: unknown[]) => writeFileSync(file, Buffer.concat([
    { type: 'session', id: sessionId, cwd: dir }, ...rows,
  ].map(row => zstdCompressSync(JSON.stringify(row) + '\n'))))
  const meter = dshUsage(sessions, createUsageStore(join(home, 'usage.json')), () =>
    [{ agent: 'deepseek', dir, sessionId, title: 'test', lastModified: 0 }])
  const recover = (ref: string, id = 'answer', preview = true) =>
    recoverDshPicture(view, id, ref, preview, cached, meter.picture)
  return { home, view, dir, record, file, meter, recover, cached }
}

test('DeepSeek가 답변에서 폴더를 생략해도 도구의 원래 파일, 같은 폴더의 다른 결과와 이전 질문의 유일한 파일을 연다', async () => {
  const { dir, recover, view } = setup([user, pic('call', 'out/한%20글.png'), reply])
  writeFileSync(join(dir, 'out/한 글.png'), png)
  writeFileSync(join(dir, 'out/second.png'), png)
  expect(await recover('한 글.png')).toEqual({ data })
  expect(await recover('second.png', 'answer', false)).toEqual({ data })
  view.entries.unshift(pic('other', 'old/한%20글.png'))
  expect(await recover('한 글.png')).toEqual({ data })
  view.entries.push({ ...user, id: 'q2' }, { ...reply, id: 'a2' })
  expect(await recover('한 글.png', 'a2')).toBeUndefined()
  view.entries.shift()
  expect(await recover('한 글.png', 'a2')).toEqual({ data })
  expect(await recover('second.png', 'a2')).toBeUndefined()
})

test('상대 이미지 주소의 한글·공백과 쿼리를 해석하고 인코딩한 경로 이탈은 허용하지 않는다', async () => {
  const { dir, recover } = setup([user, pic('call', 'out/한%20글.png'), reply])
  writeFileSync(join(dir, 'out/한 글.png'), png)
  const name = encodeURIComponent('한 글.png')
  expect(await recover(name + '?v=2#preview')).toEqual({ data })
  expect(await recover('out/' + name, 'picture:call:1')).toEqual({ data })
  for (const ref of ['%2e%2e/한 글.png','x/%2e%2e/out/한 글.png','%00한 글.png','https%3A%2F%2Fexample.com/한 글.png']) {
    expect(await recover(ref)).toBeUndefined()
  }
})

test('공백과 퍼센트가 들어간 실제 이미지 파일 이름도 같은 도구의 결과로 찾는다', async () => {
  const { dir, recover } = setup([user, pic('call','out/달성률 100%.png'), reply])
  writeFileSync(join(dir, 'out/달성률 100%.png'), png)
  expect(await recover('달성률 100%.png')).toEqual({ data })
  expect(await recover('달성률%20100%25.png')).toEqual({ data })
  expect(await recover('%2e%2e/달성률 100%.png')).toBeUndefined()
})

test('실패한 문서 읽기나 다른 호출이 같은 ID를 재사용하면 기존 폴더에서 이미지를 추측하지 않는다', async () => {
  const { dir, record, file, recover } = setup([user, { ...pic('call', 'card.png'), id:'picture:docs:file:0' }])
  writeFileSync(join(dir,'out/card.png'), png)
  const call = { type:'tool/call', data:{ callId:'docs', name:'bash', arguments:JSON.stringify({ command:'cat out/guide.md' }) } }
  const picture = () => recover('card.png','picture:docs:file:0')
  const result = (isError:boolean) => ({ type:'tool/result', data:{ message:{ toolCallId:'docs', isError, content:[{type:'text'}] } } })
  record(call, result(false))
  expect(await picture()).toEqual({ data })
  appendFileSync(file,zstdCompressSync(JSON.stringify(result(true)) + '\n'))
  expect(await picture()).toBeUndefined()
  record(call, { type:'tool/call', data:{ callId:'docs', name:'other' } })
  expect(await picture()).toBeUndefined()
})

test('새 기록의 마지막 프레임이 쓰이는 중에도 앞서 완료된 도구의 이미지를 복원한다', async () => {
  const { dir, record, file, recover, meter } = setup([user, { ...pic('call', 'card.png'), id:'picture:docs:file:0' }])
  writeFileSync(join(dir, 'out/card.png'), png)
  record({ type:'tool/call', data:{ callId:'docs', name:'bash', arguments:JSON.stringify({ command:'cat out/guide.md' }) } })
  const next = zstdCompressSync('{"type":"partial"}\n')
  appendFileSync(file, next.subarray(0,6))
  expect(await recover('card.png', 'picture:docs:file:0')).toEqual({ data })
  expect((await meter.report(Date.now())).incomplete).toBe(1)
  appendFileSync(file, next.subarray(6))
  expect((await meter.report(Date.now())).incomplete).toBe(0)
})

test('같은 경로의 더 긴 기록으로 교체해도 예전 이미지 호출의 색인을 재사용하지 않는다', async () => {
  const { dir, record, file, recover, view } = setup([user, { ...pic('call','card.png'), id:'picture:docs:file:0' }])
  writeFileSync(join(dir,'out/card.png'), png)
  const call = { type:'tool/call', data:{ callId:'docs', name:'bash', arguments:JSON.stringify({ command:'cat out/guide.md' }) } }
  const picture = () => recover('card.png', 'picture:docs:file:0')
  record(call)
  expect(await picture()).toEqual({ data })
  // 파일을 열어 쓴 하네스는 inode를 그대로 유지할 수 있다.
  writeFileSync(file, Buffer.concat([zstdCompressSync(JSON.stringify({ type:'session', id:view.sessionId, cwd:dir + '-other' })), Buffer.alloc(4096)]))
  expect(await picture()).toBeUndefined()
  record(...Array.from({length:20},(_,i) => ({ type:'event', seq:i })))
  expect(await picture()).toBeUndefined()
  appendFileSync(file,zstdCompressSync(JSON.stringify(call) + '\n'))
  expect(await picture()).toEqual({ data })
})

test('답변에서 따로 표시한 폴더만 확인하고, 중복 이름이나 프로젝트 밖 링크는 선택하지 않는다', async () => {
  const { home, dir, recover, view } = setup([user, { ...reply, text: '`out/` 및 `drafts/`' }])
  mkdirSync(join(dir, 'drafts'))
  writeFileSync(join(dir, 'out/one.png'), png)
  expect(await recover('one.png')).toEqual({ data })
  writeFileSync(join(dir, 'drafts/one.png'), png)
  expect(await recover('one.png')).toBeUndefined()
  writeFileSync(join(home, 'private.png'), png)
  symlinkSync(join(home, 'private.png'), join(dir, 'out/private.png'))
  expect(await recover('private.png')).toBeUndefined()
  expect(await recover('../private.png')).toBeUndefined()
  view.entries = [reply, pic('future', 'out/one.png')]
  expect(await recover('one.png')).toBeUndefined()
})

test('도구가 준 실시간 첨부는 현재 세션에서만 같은 이름의 본문 그림에 연결한다', async () => {
  const { view } = setup([user, pic('call', 'attachment:current', ['out/card.webp']), reply])
  const active = vi.fn(async () => ({ data }))
  expect(await recoverDshPicture(view, 'answer', 'card.webp', true, active)).toEqual({ data })
  expect(active).toHaveBeenCalledWith('attachment:current')
  for (const ref of ['../card.webp', 'https://example.org/card.webp', 'other/card.webp']) {
    expect(await recoverDshPicture(view, 'answer', ref, true, active)).toBeUndefined()
  }
  expect(await recoverDshPicture({ ...view, agent: 'codex' }, 'answer', 'card.webp', true, active)).toBeUndefined()
  expect(active).toHaveBeenCalledTimes(1)
})

test('사용량을 저장하지 못해도 검증한 압축 기록의 사본을 보고 복구 후 한 번만 집계한다', async () => {
  const { dir, home, record, recover, meter } = setup([user, pic('call', 'out/kept.png'), reply])
  const digest = createHash('sha256').update(png).digest('hex')
  const object = join(home, 'attachments/v1/objects', digest.slice(0, 2), digest)
  mkdirSync(dirname(object), { recursive:true })
  writeFileSync(object, png)
  const image = { type:'image', attachment:{ attachmentId:'sha256:' + digest, bytes:png.length } }
  const now = Date.now()
  record({ type:'tool/result', data:{ meta:{ path:join(dir,'out/kept.png') }, message:{toolCallId:'call',content:[image]} } },
    { type:'assistant/message',seq:1,time:now,data:{turn:1,usage:{inputTokens:12,outputTokens:3}} })
  const db = join(home, 'usage.json')
  writeFileSync(db,'{')
  expect(await recover('kept.png')).toEqual({data,archived:true})
  expect((await meter.report(now)).incomplete).toBe(1)
  writeFileSync(db,'{}')
  expect((await meter.report(now)).incomplete).toBe(0)
  expect((await meter.report(now)).folders[0].today.inputTokens).toBe(12)
})

test('없어진 원본과 동일 세션·호출·경로인 DeepSeek 사본만 복원하고 위변조되거나 연결된 파일은 거른다', async () => {
  const { dir, home, record, recover, view, meter } = setup([user, pic('call', 'out/old.png'), reply])
  const digest = createHash('sha256').update(png).digest('hex')
  const object = join(home, 'attachments/v1/objects', digest.slice(0, 2), digest)
  mkdirSync(dirname(object), { recursive: true })
  writeFileSync(object, png)
  const file = join(dir, 'out/old.png')
  const image = { type: 'image', attachment: { attachmentId: 'sha256:' + digest, bytes: png.length } }
  const event = { type: 'tool/result', data: { meta: { path: file }, message: { toolCallId: 'call', content: [{ type: 'text' }, image] } } }
  record(event)
  expect(await recover('old.png')).toEqual({ data, archived: true })
  expect(await recover('out/old.png', 'picture:call:1', false)).toEqual({ data, archived: true })
  expect(await meter.picture(view.sessionId, dir, 'other', file, true)).toBeUndefined()
  expect(await meter.picture(view.sessionId, dir, 'call', join(dir, 'other.png'), true)).toBeUndefined()
  expect(await meter.picture(view.sessionId, home, 'call', file, true)).toBeUndefined()
  expect(await meter.picture('other', dir, 'call', file, true)).toBeUndefined()
  record(event, { type:'tool/result', data:{ message:{ toolCallId:'call', isError:true } } })
  expect(await recover('old.png')).toBeUndefined()
  record(event)
  expect(await recover('old.png')).toEqual({ data, archived:true })
  const bad = Buffer.from(png)
  bad[bad.length - 1] ^= 1
  writeFileSync(object, bad)
  expect(await recover('old.png')).toBeUndefined()
  rmSync(object)
  writeFileSync(join(home, 'other.png'), png)
  symlinkSync(join(home, 'other.png'), object)
  expect(await recover('old.png')).toBeUndefined()
})

test('구버전 기록에서 빠진 문서 기준 경로는 같은 도구 호출의 명시적인 문서로만 복구한다', async () => {
  const { dir, record, recover } = setup([user, { ...pic('call', 'card.png'), id: 'picture:docs:file:0' }])
  writeFileSync(join(dir, 'out/card.png'), png)
  record({ type: 'tool/call', data: { callId: 'docs', name: 'bash', arguments: JSON.stringify({ command: 'cat out/guide.md' }) } })
  expect(await recover('card.png', 'picture:docs:file:0')).toEqual({ data })
  expect(await recover('card.png', 'picture:other:file:0')).toBeUndefined()
})
