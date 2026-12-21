import { expect, test, vi } from 'vitest'
import type { Desk } from './desk'
import type { DesktopLink } from './desktop-link'
import { ImageUploads } from './image-uploads'
import { registerDesk } from './desk-ipc'

const pick = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ dialog: { showOpenDialog: pick } }))

test('ChatGPT 앱의 전송 번호를 첨부 원본으로 한 번만 바꾸고 일반 파일 순서를 지킨다', async () => {
  const uploads = new ImageUploads()
  const chat = vi.fn()
  const desk = { jobs: [], active: 0, roles: [], chat } as unknown as Desk
  const desktop = { snapshot: () => ({ enabled: true }) } as unknown as DesktopLink
  let invoke!: (input: unknown) => unknown
  registerDesk((name, fn) => { if (name === 'wwg:desk') invoke = fn }, desk, desktop, () => null, uploads)
  const agent = '@desktop'
  const bytes = Buffer.alloc(8 * 1024 ** 2 + 1)
  Buffer.from('89504e470d0a1a0a00000000', 'hex').copy(bytes)
  const token = uploads.stage(bytes)
  const body = { type: 'chat', agent, text: '첨부', files: [], uploads: [{ name: 'a.txt', bytes: new Uint8Array([1]) }, { name: 'b.png', token }] }
  await expect(invoke({ ...body, agent: '@dot' })).rejects.toThrow('잘못된 요청')
  expect(chat).not.toHaveBeenCalled()
  await invoke(body)
  const files = chat.mock.calls.at(-1)![4]
  expect(files.map((f: { name: string }) => f.name)).toEqual(['a.txt', 'b.png'])
  expect(files[1].bytes.equals(bytes)).toBe(true)
  await expect(invoke(body)).rejects.toThrow('다시')
  expect(chat).toHaveBeenCalledTimes(1)
})

test('삭제된 연결의 요청을 거절하고 설정과 비밀 값은 응답에 포함하지 않는다', async () => {
  const dispatch = vi.fn()
  const chat = vi.fn()
  const desk = { jobs: [], active: 0, roles: [], dispatch, chat } as unknown as Desk
  const desktop = { snapshot: () => ({ enabled: false }) } as unknown as DesktopLink
  let invoke!: (input: unknown) => unknown
  registerDesk((name, fn) => { if (name === 'wwg:desk') invoke = fn }, desk, desktop, () => null)
  for (const type of ['bridge', 'tunnel', 'tunnelSaved', 'tunnelForget']) {
    await expect(invoke({ type, enabled: true, id: 'unused' })).rejects.toThrow('잘못된 요청')
  }
  const makeRow = (agent: string) => ({ agent, prompt: '초안', model: '', effort: '', environment: '', files: [], worktree: false })
  await expect(invoke({ type: 'submit', dir: '/tmp', rows: [makeRow('codex'), makeRow('@dot')] })).rejects.toThrow('잘못된 요청')
  await expect(invoke({ type: 'submit', dir: '/tmp', rows: [makeRow('@desktop')] })).rejects.toThrow('연결')
  await expect(invoke({ type: 'chat', agent: '@desktop', text: '보류', files: [] })).rejects.toThrow('연결')
  expect(await invoke({ type: 'list' })).toEqual({ roles: [], desktop: { enabled: false }, jobs: [], active: 0 })
  expect(pick).not.toHaveBeenCalled()
  expect(dispatch).not.toHaveBeenCalled()
  expect(chat).not.toHaveBeenCalled()
})

test('협업 기록은 해당 리드와 같은 묶음의 담당자만 요청한 시점에 답한다',async () => {
  const id = crypto.randomUUID()
  const root = { id,group:id,source:'app',team:{ decisionId:'test' } }
  const member = { id:crypto.randomUUID(),group:id,step:{} }
  const unrelated = { id:crypto.randomUUID(),group:'other' }
  const desk = { jobs:[root,member,unrelated],get:(key:string) => key === id ? root : member } as unknown as Desk
  let lookup!: (input: unknown) => unknown
  registerDesk((name,fn) => { if (name === 'wwg:teamHistory') lookup = fn },desk,{} as DesktopLink,() => null)
  await expect(lookup(id)).resolves.toEqual([root,member])
  await expect(lookup('../')).rejects.toThrow()
  await expect(lookup(member.id)).rejects.toThrow()
})

test('담당자 연결은 앱이 보관한 작업 번호만 받고 렌더러의 CLI와 경로를 받지 않는다',async () => {
  const id = crypto.randomUUID()
  const openTeamMember = vi.fn(async () => ({ key:'기존 세션' }))
  let open!: (input:unknown) => unknown
  registerDesk((name,fn) => { if (name === 'wwg:openTeamMember') open = fn },
    { openTeamMember } as unknown as Desk,{} as DesktopLink,() => null)
  for (const input of [null,'/tmp',{ id,agent:'claude',dir:'/tmp' }]) await expect(open(input)).rejects.toThrow()
  await expect(open(id)).resolves.toEqual({ key:'기존 세션' })
  expect(openTeamMember.mock.calls).toEqual([[id]])
})
