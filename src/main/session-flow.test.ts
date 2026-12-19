import { afterEach, expect, test, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type { SessionView } from '../shared/types'
import { createQueue } from './queue'
import { NO_CHECKPOINT, REWIND_BUSY, SessionManager, type AgentRun, type Sdk } from './sessions'
import { TurnStore } from './turns'

const dispose: (() => Promise<void>)[] = []
afterEach(async () => { for (const clean of dispose.splice(0).reverse()) await clean() })
const delay = () => new Promise<void>(resolve => setImmediate(resolve))
async function wait(test: () => boolean) { await vi.waitFor(() => expect(test()).toBe(true), { timeout:3000, interval:5 }) }

async function fixture(replay = true) {
  const root = await mkdtemp(join(tmpdir(),'wwg-session-flow-'))
  dispose.push(() => rm(root,{recursive:true,force:true}))
  const dir = join(root,'project')
  const path = join(dir,'text.txt')
  const keychain = { available:vi.fn(async () => true), encrypt:async (txt:string)=>Buffer.from(txt).reverse(), decrypt:async (b:Buffer)=>b.reverse().toString() }
  const turns = new TurnStore(join(root,'turns'),keychain)
  await turns.files.setEncrypted(true)
  await mkdir(dir)
  await writeFile(path, '원본')
  const sessions = new Map<string, { user: string; response: string }[]>()
  const cli = replay ? 'codex' : 'deepseek'
  const prompts: string[] = []
  const intros: (string | undefined)[] = []
  const sdk: Sdk = {
    listSessions: async () => [...sessions.keys()].map(sessionId => ({ sessionId,summary:'기존 세션',lastModified:1 })),
    getSessionMessages: async () => [],
    deleteSession: async id => { sessions.delete(id) },
    query: ({ options, prompt }) => {
      const out = createQueue<SDKMessage>()
      const send = (m: unknown) => out.push(m as SDKMessage)
      const id = options.resume ?? 's-'+sessions.size
      const sp = options.systemPrompt
      intros.push(sp && typeof sp === 'object' && !Array.isArray(sp) && sp.type === 'preset' ? sp.append : undefined)
      const rows = sessions.get(id) ?? []
      sessions.set(id, rows)
      const respond = (text: string) => send({ type:'assistant', parent_tool_use_id:null,message:{role:'assistant',content:[{type:'text',text}]} })
      if (options.resume && replay) for (const row of rows) {
        send({type:'user',message:{role:'user',content:row.user}})
        respond(row.response)
      }
      send({type:'system', subtype:'init', session_id:id, model:'local', supportsReplay:replay, resumedWithoutHistory:!!options.resume && !replay})
      const state = (value:string) => send({type:'system',subtype:'session_state_changed',state:value})
      state('idle')
      void (async () => {
        for await (const m of prompt) {
          const user = String(m.message.content)
          const response = '응답 ' + (rows.length+1)
          state('running')
          prompts.push(user)
          rows.push({user,response})
          await writeFile(path, user)
          respond(response)
          send({type:'result',subtype:'success',session_id:id,is_error:false})
          state('idle')
        }
      })()
      return { [Symbol.asyncIterator]: () => out.iterable[Symbol.asyncIterator](), close:out.end, interrupt:async()=>{},
        supportedModels:async()=>[], setModel:async()=>{},setPermissionMode:async()=>{} } as unknown as AgentRun
    },
  }
  const open = async (id?:string) => {
    const manager = new SessionManager({sdk:{...sdk,listSessions:async()=>[]},agents:{[cli]:sdk},env:{},turns,
      emit:()=>{},readGit:async()=>({isRepo:false,branch:null,changes:[]})})
    dispose.push(() => manager.closeAll())
    if (id) await manager.list(dir)
    const view = await manager.open(dir, id ?? null, cli)
    await manager.models(view.key)
    await delay()
    const ask = async (body:string, target:SessionView = view) => {
      const count = prompts.length
      await manager.send(target.key, body)
      await wait(() => target.state === 'idle' && prompts.length > count)
    }
    return {manager,view,ask}
  }
  return { root,dir,open,turns,prompts,intros,keychain,path,read:()=>readFile(path,'utf8') }
}

for (const replay of [true,false]) test((replay?'Codex 순서 복원':'dsh 로컬 텍스트') + ' · 앱 재시작 후 이전 질문부터 파일 되돌리기 및 취소',async () => {
  const f = await fixture(replay)
  const first = await f.open()
  await first.ask('질문 하나')
  await first.ask('질문 둘')
  expect(first.view.checkpoints?.map(p => p.count)).toEqual([1,1])
  await first.manager.closeAll()
  const { manager,view } = await f.open(first.view.sessionId!)
  const questions = view.entries.filter(e=>e.kind==='user')
  expect(questions.map(e=>e.text)).toEqual(['질문 하나','질문 둘'])
  const id = questions[0].id
  expect(view.checkpoints?.[0]).toMatchObject({ id,count:1 })
  expect(await manager.rewind(view.key,id,async()=>false)).toBeNull()
  expect(await f.read()).toBe('질문 둘')
  await manager.rewind(view.key,id,async message=>{
    expect(message).toContain('수정  text.txt')
    await expect(manager.send(view.key,'다른 작업')).rejects.toThrow('복원')
    await expect(manager.rewind(view.key,id,async()=>true)).rejects.toThrow(REWIND_BUSY)
    return true
  })
  expect(await f.read()).toBe('원본')
  expect(view.checkpoints?.[0].undo).toBe(true)
  await manager.rewind(view.key,id,async()=>true)
  expect(await f.read()).toBe('질문 둘')
  expect(view.checkpoints?.[0].undo).toBe(false)
  await manager.remove(view.sessionId!,async()=>true)
  expect(await readdir(join(f.root,'turns'))).toEqual(['.encrypted'])
})

test('분기하면 앞선 답변만 참고 자료로 넣고, 곁대화에는 원글 전체가 유입되지 않는다',async () => {
  const f = await fixture()
  const { manager,view,ask } = await f.open()
  await ask('이전 질문')
  await ask('다시 쓸 글')
  const original = structuredClone(view.entries)
  const branch = await manager.fork(view.key,view.entries[2].id)
  expect(branch.text).toBe('다시 쓸 글')
  expect(branch.view.entries.map(e=>e.kind)).toEqual(['user','assistant'])
  expect(branch.view.sessionId).not.toBe(view.sessionId)
  expect(f.intros.at(-1)).toContain('이전 질문')
  expect(f.intros.at(-1)).not.toContain('다시 쓸 글')
  expect(f.prompts).toHaveLength(2)
  await ask('새 요청',branch.view)
  const aside = await manager.fork(view.key,view.entries[1].id,'aside')
  expect(aside.view.entries).toHaveLength(0)
  expect(aside.text).toBe('')
  expect(f.intros.at(-1)).toBeUndefined()
  expect(view.entries).toEqual(original)
  await manager.closeAll()
  const restored = await f.open(branch.view.sessionId!)
  expect(restored.view.origin?.sessionId).toBe(view.sessionId)
  expect(restored.view.entries.map(e=>e.kind==='user'||e.kind==='assistant'?e.text:e.kind)).toEqual(['이전 질문','응답 1','새 요청','응답 1'])
  expect(f.intros.at(-1)).toBeUndefined()
  await expect(restored.manager.rewind(restored.view.key,restored.view.entries[0].id,async()=>true)).rejects.toThrow(NO_CHECKPOINT)
})

test('파일 확인 중 중단하면 대기 중인 지시도 전송하지 않는다',async () => {
  const f = await fixture()
  const { manager,view } = await f.open()
  let resume!: (value: boolean) => void
  f.keychain.available.mockImplementationOnce(()=>new Promise(r=> {resume=r}))
  const start = manager.send(view.key,'중단 테스트')
  await wait(()=>!!resume)
  await manager.interrupt(view.key)
  resume(true)
  await expect(start).rejects.toThrow('메시지를 보내기 전에')
  expect(f.prompts).toEqual([])
  expect(view.state).toBe('idle')
})

test('암호화 실패는 작업 전송을 막지 않으며 평문을 쓰지 않는다',async () => {
  const f = await fixture(false)
  f.keychain.available.mockResolvedValue(false)
  const { ask,view } = await f.open()
  await ask('정상 질문')
  expect(await f.read()).toBe('정상 질문')
  expect(view.entries.some(e=>e.kind==='note'&&e.text.includes('키체인'))).toBe(true)
  expect(await readdir(join(f.root,'turns'))).toEqual(['.encrypted'])
})

test('취소용 사본을 준비하는 중 글이 바뀌면 사용자 파일을 보존하고 잘못된 취소 기록을 걷는다',async()=>{
  const f = await fixture()
  const { manager,view,ask } = await f.open()
  await ask('새 파일 내용')
  const before = view.checkpoints!
  const save = f.turns.write.bind(f.turns)
  vi.spyOn(f.turns,'write').mockImplementationOnce(async(ref,book)=>{
    await save(ref,book)
    await writeFile(f.path,'사용자가 수정한 내용')
  })
  const result = await manager.rewind(view.key,view.entries[0].id,async()=>true)
  expect(result).toContain('되돌리지 않았습니다')
  expect(await f.read()).toBe('사용자가 수정한 내용')
  expect(view.checkpoints).toEqual(before)
  await manager.closeAll()
  expect((await f.open(view.sessionId!)).view.checkpoints?.[0].undo).toBe(false)
})

test('취소용 사본을 기록하지 못하면 원본은 바뀌지 않는다',async()=>{
  const f = await fixture()
  const { manager,view,ask } = await f.open()
  await ask('보존할 내용')
  vi.spyOn(f.turns,'write').mockRejectedValueOnce(new Error('disk full'))
  await expect(manager.rewind(view.key,view.entries[0].id,async()=>true)).rejects.toThrow('저장하지 못해')
  expect(await f.read()).toBe('보존할 내용')
  expect(view.checkpoints?.[0].undo).toBe(false)
})
