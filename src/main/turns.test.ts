import { afterEach, expect, test } from 'vitest'
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionView } from '../shared/types'
import { linked, pointFor, remember, TurnStore, type Book } from './turns'

const dirs: string[] = []
afterEach(async () => { for (const d of dirs.splice(0)) await rm(d, { recursive: true, force:true }) })
const users = (...rows: string[]) => ({ entries: rows.map((text, i) => ({ kind:'user',id:'u'+i,text })) }) as SessionView
const data = { anchor:'root', skipped:0, changes:[{path:'a',before:{text:'기존 내용',mode:420},after:null}] }

test('복원 지점은 같은 질문이 여러 번 나와도 순서와 기록이 일치하는 곳에만 붙는다',() => {
  const view = users('첫 글', '반복', '반복')
  const book:Book = { points:[pointFor(view,'u2',data)] }
  const replay = users('첫 글', '반복', '반복')
  replay.entries.forEach((e,i) => { e.id = 'm'+i })
  expect(linked(replay,book).marks).toEqual([{ id:'m2',count:1,undo:false }])
  replay.entries.shift()
  expect(linked(replay,book).marks).toEqual([])
  expect(linked(users('첫 글','반복','다른 글'),book).marks).toEqual([])
})

test('복원한 뒤 새 질문을 보내면 새 기록을 갈라 보존하고 최근 30개를 유지한다', () => {
  const view = users(...Array.from({ length:40 },(_,i) => String(i)))
  const book:Book = { points:[] }
  for (let i=0; i<39; ++i) remember(book, view, false, undefined, pointFor(view,'u'+i,data))
  expect(book.points).toHaveLength(30)
  book.undo = { target:'u35', data }
  expect(linked(view,book).marks.find(p=>p.id === 'u35')?.undo).toBe(true)
  remember(book,view,true,undefined,pointFor(view,'u39',data))
  expect(book.undo).toBeUndefined()
  expect(book.points.slice(-2).map(p=>p.id)).toEqual(['u34','u39'])
  expect(book.history).toHaveLength(40)
})

test('폴더, CLI, 세션을 구별하고 암호화 저장하고, 훼손된 기록은 보존한다',async () => {
  const root = await mkdtemp(join(tmpdir(),'wwg-turns-'))
  dirs.push(root)
  const store = new TurnStore(root, {
    available: async()=>true, encrypt:async text => Buffer.from(text).reverse(), decrypt:async bytes => bytes.reverse().toString(),
  })
  await store.files.setEncrypted(true)
  const ref = { dir: '/프로젝트',agent:'deepseek',sessionId:'s/../../foo' }
  const view = users('민감한 질문')
  const book:Book = { points:[] }
  remember(book,view,true,undefined,pointFor(view,'u0',data))
  await store.write(ref,book)
  expect(await store.read(ref)).toEqual(book)
  expect(await store.read({...ref,dir:'/다른 프로젝트'})).toEqual({ points:[] })
  expect(await store.read({...ref,agent:'codex'})).toEqual({ points:[] })
  const file = join(root, (await readdir(root)).find(n => n.endsWith('.wwg'))!)
  expect((await stat(file)).mode & 0o777).toBe(0o600)
  expect((await readFile(file)).includes('기존 내용')).toBe(false)
  await writeFile(file,'corrupt')
  await expect(store.read(ref)).rejects.toThrow('기존 파일')
  expect(await readFile(file,'utf8')).toBe('corrupt')
  await store.remove(ref)
  expect(await readdir(root)).toEqual(['.encrypted'])
})

test('Claude 팀 복원은 일반 질문과 다른 팀의 기록을 건드리지 않는다',() => {
  const view = users('첫 자동 팀','일반 질문','둘째 팀','새 팀')
  const first = { ...pointFor(view,'u0',data),team:true }
  const second = { ...pointFor(view,'u2',{ ...data,anchor:'other',changes:[{ ...data.changes[0],path:'b' }] }),team:true }
  const book:Book = { points:[first,second] }
  const marks = () => linked(view,book).marks
  expect(marks()).toEqual([
    { id:'u0',count:1,team:true,undo:false,reason:undefined },
    { id:'u2',count:1,team:true,undo:false,reason:undefined },
  ])
  book.undo = { target:'u0', data }
  expect(marks().map(m => [m.id,m.undo])).toEqual([['u0',true],['u2',false]])
  remember(book,view,false,undefined,{ ...pointFor(view,'u3',data),team:true })
  expect(marks().map(m => m.id)).toEqual(['u2','u3'])
  expect(book.undo).toBeUndefined()
})

test('DeepSeek 재연결용 기록은 로컬 그림의 위치만 유지하고 외부 주소·바이너리·다른 폴더를 버린다', () => {
  const book: Book = { points: [] }
  const view = { ...users('그림 보여 줘'), agent: 'deepseek', dir: '/project' }
  for (const [index, picture] of [
    'attachment:old', 'data:image/png;base64,AAAA', 'https://host/card.png?key=private',
    '../outside.jpg', '/another/foo.png', '../%2E%2E/secret.png', 'file:///project/cover.webp',
    'docs/../images/first.png?v=1', 'gallery/%ED%95%9C%20%EA%B8%80.jpg',
  ].entries()) view.entries.push({ kind:'assistant', text:'', id:'image'+index, picture })
  view.entries.push({ kind:'assistant', id:'kept', text:'', picture:'attachment:temp', pictureFallbacks:['/project/image.jpg'] },
    { kind:'assistant', id:'many', text:'', picture:'a.png', pictureFallbacks:['out/a.png', '../private.png'] },
    { kind:'assistant', id:'answer', text:'여기 있습니다.' })
  remember(book, view, true)
  expect(book.history).toMatchObject([
    { id:'u0' }, { picture:'cover.webp' }, { picture:'images/first.png' }, { picture:'gallery/%ED%95%9C%20%EA%B8%80.jpg' },
    { picture:'image.jpg' }, { picture:'a.png', pictureFallbacks:['out/a.png'] }, { id:'answer' },
  ])
  const stored = JSON.stringify(book.history)
  for (const secret of ['private', 'attachment:', 'base64', 'https:', 'outside', '/project', 'secret']) expect(stored).not.toContain(secret)
  remember(book, { ...view, agent:'other' }, true)
  expect(book.history?.map(line => line.id)).toEqual(['u0', 'answer'])
})
