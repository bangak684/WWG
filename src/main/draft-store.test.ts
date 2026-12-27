import { writeFileSync, readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, test, vi } from 'vitest'
import { DraftStore } from './draft-store'

const paths: string[] = []
afterEach(() => { for (const p of paths.splice(0)) rmSync(p, { force: true, recursive: true }) })
const fake = {
  available: async () => true,
  encrypt: async (s: string) => Buffer.from(Buffer.from(s).toString('base64')),
  decrypt: async (s: Buffer) => Buffer.from(s.toString(), 'base64').toString(),
}
const session = { kind: 'session', id: '../임시', agent: 'codex', title: '제목', at: 123, dir: '/test', session: null, text: '작성 중에 종료' }
function temp() {
  const root = mkdtempSync(join(tmpdir(), 'draft-'))
  writeFileSync(join(root, '.encrypted'), '')
  paths.push(root)
  return root
}

test('초안은 마지막 글만 남고, 첨부와 파일명에 원문이 남지 않는다', async () => {
  const root = temp()
  const shelf = new DraftStore(root, fake)
  const saving = [shelf.write(session), shelf.write({ ...session, text: '마지막 글', files: ['secret.txt'] })]
  await shelf.drain()
  await Promise.all(saving)
  const files = readdirSync(root).filter(name => name !== '.encrypted')
  expect(files).toHaveLength(1)
  expect(files[0]).toMatch(/^[0-9a-f]{64}\.draft$/)
  expect(readFileSync(join(root, files[0]), 'utf8')).not.toContain('마지막 글')
  const reload = new DraftStore(root, fake)
  expect(await reload.read()).toEqual({ items: [{ ...session, text: '마지막 글' }], failed: false })
  await reload.write({ ...session, text: '' })
  expect(readdirSync(root).filter(name => name !== '.encrypted')).toHaveLength(0)
})

test('삭제와 저장이 겹쳐도 보낸 글을 복구하지 않고, 키체인 오류 시 기존 원본을 보존한다', async () => {
  const root = temp()
  const slow = vi.fn(async (s: string) => { await new Promise((r) => setTimeout(r, 8)); return fake.encrypt(s) })
  const shelf = new DraftStore(root, { ...fake, encrypt: slow })
  const first = shelf.write(session)
  await new Promise((r) => setTimeout(r, 2))
  await Promise.all([first, shelf.write({ ...session, text: '' })])
  expect(shelf.busy).toBe(false)
  expect(readdirSync(root).filter(name => name !== '.encrypted')).toHaveLength(0)
  await shelf.write(session)
  const locked = new DraftStore(root, { ...fake, available: async () => false, decrypt: async () => { throw new Error() } })
  await expect(locked.write({ ...session, text: '잘못된 변경' })).rejects.toThrow('키체인')
  expect((await locked.read()).failed).toBe(true)
  expect((await shelf.read()).items[0]).toEqual(session)
})

test('실패한 초안만 종료 경고에 포함하고 재시도와 삭제가 성공하면 해제한다', async () => {
  let ready = false
  const shelf = new DraftStore(temp(), { ...fake, available: async () => ready })
  const other = { ...session, id: '다른 초안' }
  await Promise.allSettled([shelf.write(session), shelf.write(other)])
  expect(shelf.unsavedCount).toBe(2)
  await expect(shelf.write({ ...session, text: '수정' })).rejects.toThrow()
  expect(shelf.unsavedCount).toBe(2)
  await shelf.write({ ...other, text: '' })
  expect(shelf.unsavedCount).toBe(1)
  ready = true
  await shelf.write({ ...session, text: '최종' })
  await shelf.drain()
  expect(shelf.unsavedCount).toBe(0)
  expect((await shelf.read()).items[0].text).toBe('최종')
})

test('대기 메시지는 일반 초안과 따로 암호화하고 첨부 바이트를 남기지 않는다', async () => {
  const { Followups } = await import('./followups')
  const root = temp()
  const shelf = new DraftStore(root, fake)
  const q = new Followups((row,retry) => shelf.write(row,retry))
  const view = {sessionId:'old',title:'질문',dir:'/tmp',agent:'codex',model:'gpt',effort:'high',effortChoices:[{value:'high',displayName:'높음'}]} as import('../shared/types').SessionView
  await shelf.write({...session,session:'old'})
  const a = q.add(view,'두 번째 비밀 질문',[{mediaType:'image/png',data:'WWG_image_data'}])
  const b = q.add(view,'다음 질문',[],null)
  await Promise.all([q.backup(a),q.backup(b)])
  expect(q.snapshot()?.items.map(i=>i.backup)).toEqual(['saved','saved'])
  const records = (await shelf.read()).items
  expect(records).toHaveLength(3)
  expect(records).toContainEqual(expect.objectContaining({kind:'queued',text:a.text,images:1,effort:'high',session:'old'}))
  expect(JSON.stringify(records)).not.toContain('WWG_image_data')
  for (const name of readdirSync(root).filter(name => name !== '.encrypted')) expect(readFileSync(join(root,name),'utf8')).not.toContain(a.text)
  q.remove(a)
  q.remove(b)
  await shelf.drain()
  expect((await shelf.read()).items.map(i=>i.text)).toEqual([session.text])
})

test('키체인 오류 후 대기 글 재저장과 저장 중 취소를 처리한다', async () => {
  const { Followups } = await import('./followups')
  const shelf = new DraftStore(temp(), {...fake, available:async (retry?:boolean)=>!!retry})
  const q = new Followups((row,retry)=>shelf.write(row,retry))
  const view = {sessionId:'id',title:'제목',dir:'/tmp',agent:'codex',model:null,effort:null,effortChoices:[]} as unknown as import('../shared/types').SessionView
  const item = q.add(view,'다시 저장',[])
  await q.backup(item)
  expect(q.snapshot()?.items[0].backup).toBe('failed')
  expect(shelf.unsavedCount).toBe(1)
  await q.backup(item,true)
  expect(shelf.unsavedCount).toBe(0)
  expect(q.snapshot()?.items[0].backup).toBe('saved')
  const tempItem = q.add(view,'삭제 테스트',[])
  const write = q.backup(tempItem,true)
  q.remove(tempItem)
  await write
  await shelf.drain()
  expect((await shelf.read()).items.map(i=>i.text)).toEqual(['다시 저장'])
})

test('모델 변경 전후 대기열의 자동 강도만 갱신하고 먼저 시작한 백업 응답은 덮어쓰지 않는다', async () => {
  const { Followups } = await import('./followups')
  const shelf = new DraftStore(temp(),fake)
  const q = new Followups(row => shelf.write(row))
  const view = {sessionId:'old',title:'질문',dir:'/tmp',agent:'codex',model:'old',effort:'high',effortChoices:[{value:'high',displayName:'높음'}]} as import('../shared/types').SessionView
  const a = q.add(view,'자동 강도',[])
  const b = q.add(view,'자동 이어받기',[])
  const c = q.add(view,'지정한 강도',[],'high')
  const d = q.add(view,'지정한 강도 이어받기',[])
  const backups = q.items.map(item => q.backup(item))
  const changed = q.applySettings({ ...view, model:'new', effort:null, effortChoices:[] })
  expect(changed).toEqual([a,b])
  expect([a,b,c,d].map(i => [i.model,i.effort])).toEqual([['new',null],['new',null],['new','high'],['new','high']])
  await Promise.all([...backups, ...changed.map(item => q.backup(item))])
  await shelf.drain()
  const records = (await shelf.read()).items
  expect(records).toHaveLength(4)
  for (const item of [a,b,c,d]) expect(records.find(r => r.text === item.text)?.effort).toBe(item.effort)
})
