import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import type { SessionView } from '../shared/types'
import { personalStorage } from './storage'
import { remember, type Book } from './turns'

const dirs: string[] = []
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive:true, force:true }) })
const row = { id: 'local', kind: 'session', title: '제목', text: '보내지 않은 글', dir: '/work', agent: 'codex', session: null, at: Date.now() }
const ref = { dir: '/work', agent:'codex', sessionId:'id' }
const name = (id: string) => createHash('sha256').update(id).digest('hex') + '.draft'
const seal = (text: string) => Buffer.from(text).reverse()
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'wwg-records-'))
  dirs.push(dir)
  const vault = { available: vi.fn(async () => true), encrypt: vi.fn(async (s:string) => seal(s)), decrypt: vi.fn(async (buf:Buffer) => Buffer.from(buf).reverse().toString()) }
  const confirm = vi.fn(async () => true)
  const reopen = () => personalStorage(dir, vault, confirm)
  return { dir, vault, confirm, reopen, ...reopen(), saved: join(dir,'records','drafts',name(row.id)) }
}

test('개인용 시작, 초안, 전송 대기, 파일 이력, 대화 복원 및 재시작 모두 키체인 호출 0회', async () => {
  const f = await setup()
  f.vault.available.mockResolvedValue(false)
  expect(await f.turns.available()).toBe(true)
  await f.drafts.write(row)
  await f.drafts.write({ ...row, id:'q', kind:'queued' })
  await f.turns.write(ref, { points:[], history:[{kind:'assistant',id:'x',text:'이전 대화'}] })
  expect((await stat(f.saved)).mode & 0o777).toBe(0o600)
  expect((await stat(join(f.dir, 'records', 'drafts'))).mode & 0o777).toBe(0o700)
  expect(JSON.parse(await readFile(f.saved,'utf8')).text).toBe(row.text)
  const reopened = f.reopen()
  expect((await reopened.drafts.read()).items).toHaveLength(2)
  expect((await reopened.turns.read(ref)).history?.[0].text).toBe('이전 대화')
  expect(await reopened.state()).toMatchObject({drafts:{encrypted:false},turns:{encrypted:false}})
  for (const spy of Object.values(f.vault)) expect(spy).not.toHaveBeenCalled()
})
test('저장 시각 기준 7일 뒤 정리하고 암호화 변환은 보존 기간을 늘리지 않는다', async () => {
  const f = await setup()
  await f.drafts.write(row)
  await f.drafts.write({ ...row, id:'keep' })
  const expired = new Date(Date.now() - 8 * 86400_000)
  await utimes(f.saved, expired, expired)
  await f.change('drafts',true)
  expect((await f.drafts.read()).items.map(d => d.id)).toEqual(['keep'])
})
test('항목별 설정은 기존 기록도 바꾸고, 거절하거나 저장이 실패해도 평문으로 떨어지지 않는다', async () => {
  const f = await setup()
  await f.drafts.write(row)
  f.vault.available.mockResolvedValueOnce(false)
  await expect(f.change('drafts',true)).rejects.toThrow('키체인')
  expect((await f.state()).drafts.encrypted).toBe(false)
  await f.change('drafts',true)
  expect((await f.reopen().state()).turns.encrypted).toBe(false)
  const bytes = await readFile(f.saved)
  expect(bytes.toString()).not.toContain(row.text)
  f.vault.encrypt.mockRejectedValueOnce(Error('locked'))
  await expect(f.drafts.write({ ...row,text:'유실 방지' })).rejects.toThrow()
  expect(await readFile(f.saved)).toEqual(bytes)
  f.confirm.mockResolvedValueOnce(false)
  await f.change('drafts',false)
  expect((await f.state()).drafts.encrypted).toBe(true)
  await f.change('drafts',false)
  expect(JSON.parse(await readFile(f.saved,'utf8'))).toEqual(row)
  await expect(f.change('bad',true)).rejects.toThrow('잘못된 요청')
  await expect(f.change('turns','false')).rejects.toThrow('잘못된 요청')
})
test('이전 암호문은 요청 전에는 열지 않고 중복·손상된 기록은 그대로 둔다', async () => {
  const f = await setup()
  const old = join(f.dir, 'drafts')
  await mkdir(old)
  await writeFile(join(old,name(row.id)),seal(JSON.stringify(row)))
  await writeFile(join(old,name('other')),seal(JSON.stringify({...row,id:'other'})))
  await writeFile(join(old,name('bad')),'broken')
  await symlink(join(old,name(row.id)),join(old,name('link')))
  expect((await f.drafts.read()).items).toEqual([])
  await f.drafts.write({ ...row,text:'최신 초안' })
  expect((await f.state()).drafts.legacy).toBe(4)
  f.confirm.mockResolvedValueOnce(false)
  await f.change('drafts','import')
  for (const spy of Object.values(f.vault)) expect(spy).not.toHaveBeenCalled()
  expect(await f.change('drafts','import')).toEqual({moved:1,skipped:1,failed:2})
  expect(await readdir(old)).toHaveLength(3)
  expect((await f.drafts.read()).items.map(d => d.text)).toContain('최신 초안')
  expect(await readFile(join(old,name(row.id)))).toEqual(seal(JSON.stringify(row)))
})
test('이전 파일 이력은 내용 확인 후 옮기고 재시작 시 바로 복원한다', async () => {
  const f = await setup()
  const old = join(f.dir,'turn-history')
  await mkdir(old)
  const id = createHash('sha256').update(JSON.stringify([ref.dir,ref.agent,ref.sessionId])).digest('hex') + '.wwg'
  const book = { points:[], history:[{id:'u',kind:'user',text:'이전 질문'}] }
  await writeFile(join(old,id),seal(JSON.stringify({version:1,id,book})))
  expect(await f.turns.read(ref)).toEqual({points:[]})
  expect(f.vault.decrypt).not.toHaveBeenCalled()
  expect(await f.change('turns','import')).toMatchObject({moved:1})
  expect(await f.reopen().turns.read(ref)).toEqual(book)
  expect(await readdir(old)).toEqual([])
})
test('변환 중 실패해도 원본으로 재시도하며 동시에 들어온 새 글은 최신 설정으로 저장한다', async () => {
  const f = await setup()
  await f.drafts.write(row)
  f.vault.encrypt.mockRejectedValueOnce(Error('중단'))
  await expect(f.change('drafts',true)).rejects.toThrow('중단')
  expect((await f.state()).drafts).toMatchObject({encrypted:true,incomplete:true})
  expect((await f.drafts.read()).items[0]).toEqual(row)
  await Promise.all([f.change('drafts',true), f.drafts.write({...row,text:'새 글'})])
  expect((await f.state()).drafts.incomplete).toBe(false)
  expect((await readFile(f.saved,'utf8'))).not.toContain('새 글')
  expect((await f.reopen().drafts.read()).items[0].text).toBe('새 글')
})
test('초안과 보조 기록의 알려진 인증 헤더는 가리고 CLI가 복원하면 중복 텍스트는 남기지 않는다', async () => {
  const f = await setup()
  const text = 'Bearer EXAMPLE_SECRET_HEADER'
  await f.drafts.write({...row,text,title:text})
  expect(await readFile(f.saved,'utf8')).not.toContain('EXAMPLE_SECRET_HEADER')
  const view = { entries: [{kind:'user',id:'u',text}] } as SessionView
  const book: Book = { points:[] }
  remember(book,view,true)
  expect(book.history?.[0].text).toBe('Bearer ••••')
  expect(view.entries[0]).toMatchObject({text})
  remember(book,view,false)
  expect(book.history).toBeUndefined()
})
