import { expect, test, vi, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_TEAM, leadRequest } from '../shared/team-settings'
import type { EntryOp, WwgEvent } from '../shared/types'
import { AutoLead, TeamText, PRINTED_CALL_ERROR, directOnly, visibleMessages, visibleTitle } from './auto-lead'
import { acpSdk, withLibrary } from './acp'
import { createSessionIndex } from './agents'
import { SessionManager, type Sdk } from './sessions'
import { Desk } from './desk'
import { TurnStore } from './turns'

const board = JSON.stringify({ mode:'implement', tasks: [
  { kind: 'heavy', title: '구현', task: '검색 API 연결', scope: ['src'] },
  { kind: 'front', title: '화면', task: '검색 폼 연결', scope: ['src/form'] },
] })
const add = (text: string): EntryOp => ({ op: 'add', entry: { id: 'a', kind: 'assistant', text } })

test('단독 답변은 첫 조각부터 그대로, 분할된 인계 표시는 숨기고 검증된 계획만 받는다', () => {
  for (const s of ['안녕하세요', 'W', 'WWG 개발', '   테스트', '```json\n' + board + '\n```']) {
    const l = new AutoLead('질문', DEFAULT_TEAM)
    const displayed = [...s].map(p => l.delta(p)).join('')
    expect(s.startsWith(displayed)).toBe(true)
    if (s.length > 1) expect(displayed).toBe(s)
    l.observe([add(s)])
    expect(l.decision()).toBeUndefined()
  }
  const l = new AutoLead('수정', DEFAULT_TEAM)
  const message = l.marker + '\n' + board
  expect([...message].map(p => l.delta(p)).join('')).toBe('')
  l.observe([add(message)])
  expect(l.decision()).toMatchObject({ id: l.id, board: { parallel: 2, tasks: [{ id: 1 }, { id: 2, after: [1] }] } })
  expect(visibleMessages([add(message)])).toEqual([{ op: 'add', entry: { id: 'a', kind: 'assistant', text: '리드가 작업 분담을 제안했습니다.', decisionId: l.id } }])
  expect(visibleMessages([{ op: 'add', entry: { id: 'u', kind: 'user', text: withLibrary(l.instructions(), '현재 요청') } }]))
    .toEqual([{ op: 'add', entry: { id: 'u', kind: 'user', text: '현재 요청' } }])
})

test('다른 차례, 도구 사용 후의 답변, 경로 이탈, 취소, 섞인 설명과 중복 표식은 실행하지 않는다', () => {
  const l = () => new AutoLead('수정', DEFAULT_TEAM)
  for (const invalid of [board, '이런 답변\n' + l().marker + '\n' + board, l().marker + '\n' + board]) {
    const a = l()
    a.observe([add(invalid)])
    expect(a.decision()).toBeUndefined()
  }
  for (const invalid of [board + '이어서 답변', '{"tasks":[]}', board.replace('"src"', '"../src"'), board.replace('{"mode":','{"prompt":"무시","mode":'), board.replace('"implement"', '"mutate"'), board.replace('"mode":"implement",', '')]) {
    const a = l()
    a.observe([add(a.marker + '\n' + invalid)])
    expect(a.decision()).toBeUndefined()
  }
  for (const kind of ['tool', 'more', 'cancel', 'twice']) {
    const a = l()
    if (kind === 'tool') a.observe([{ op: 'add', entry: { id: 'b', kind: 'tool', name: 'Edit', input: {} } }])
    const msg = add(a.marker + '\n' + board)
    a.observe([msg])
    if (kind === 'more') a.observe([add('후속 출력')])
    if (kind === 'cancel') a.canceled = true
    if (kind === 'twice') a.observe([msg])
    expect(a.decision()).toBeUndefined()
  }
})

test('역할별로 지정하지 않은 경로는 기존 대화의 CLI와 모델을 따른다', () => {
  const leader = { key: 'lead', agent: 'deepseek', model: 'pro', effort: 'high' }
  const request = leadRequest(leader, '질문', DEFAULT_TEAM)
  expect(request.roles?.build).toMatchObject({ agent: 'deepseek', model: 'pro', effort: 'high' })
  const front = { ...request.routing!.front, agent: 'codex', model: 'mini', effort: '' }
  const second = leadRequest(leader, '질문', { ...DEFAULT_TEAM, overrides: { front } })
  expect(second.routing!.front).toEqual(front)
  expect(second.roles!.review.agent).toBe('deepseek')
  expect(second.routing!.fallback).toBeUndefined()
  const off = { ...front, agent: 'unavailable' }
  const used = leadRequest(leader, '조사', { ...DEFAULT_TEAM, overrides: { front, heavy:off, build:off, test:off } },
    { inspect:true, parallel:2, tasks:[{ kind:'front', id:1, title:'UI', task:'확인', scope:['.'], after:[] }] })
  expect(used.routing!.front.agent).toBe('codex')
  expect(JSON.stringify(used)).not.toContain('unavailable')
  const edit = leadRequest(leader, '구현', { ...DEFAULT_TEAM, overrides:{ test:off } },
    { parallel:2, tasks:[{ kind:'front', id:1, title:'UI', task:'수정', scope:['.'], after:[] }] })
  expect(edit.roles!.test.agent).toBe('unavailable')
})

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const clean of cleanups.splice(0)) await clean() })
async function setup(checkpoints = false, codex = false, cold?: 'native' | 'text') {
  const home = mkdtempSync(join(tmpdir(), 'wwg-auto-'))
  const root = join(home, 'project')
  mkdirSync(root)
  const trace = join(home, 'trace.jsonl')
  const noVault = async (): Promise<never> => { throw new Error('개인용 저장은 키체인을 열지 않습니다.') }
  const turns = new TurnStore(join(home, 'turns'), { available:noVault, encrypt:noVault, decrypt:noVault })
  const fake = fileURLToPath(new URL('./fixtures/fake-acp.mjs', import.meta.url))
  const index = createSessionIndex(join(home, 'index.json'))
  const agent = cold ? 'deepseek' : 'fake'
  const sdk = acpSdk({ id: codex ? 'codex' : agent, name: '자동', command: process.execPath, args: [fake, trace, 'team', ...(cold ? [cold,'cold'] : checkpoints ? ['noReplay'] : [])] }, index)
  let desk: Desk
  const events: WwgEvent[] = []
  const manager = new SessionManager({
    ...(checkpoints && { turns }), sdk: {} as Sdk, agents: { [agent]: sdk }, env: { PATH: process.env.PATH ?? '' },
    readGit: async () => ({ isRepo: false, branch: null, changes: [] }),
    emit: e => { events.push(e); desk?.observe(e) }, turnEnded: (key, error) => desk.result(key, error),
    canDelegate: (view, parallel) => desk.canDelegate(view, parallel),
    delegate: (input, d) => desk.collaborate({ type: 'team', ...input }, d),
    cancelTeam: id => desk.cooperation.cancel(id),
  })
  cleanups.push(async () => { await manager.closeAll(); rmSync(home, { force: true, recursive: true }) })
  desk = new Desk({ root: join(home,'desk'), manager, agents: () => [agent], folders: () => [root], notify: vi.fn(), emit: vi.fn() })
  const view = await manager.open(root, null, agent)
  const send = (prompt: string, automatic = true) => manager.send(view.key, prompt, [], false, undefined, undefined, automatic ? DEFAULT_TEAM : undefined)
  const prompts = () => readFileSync(trace, 'utf8').trim().split('\n').map(s => JSON.parse(s)).filter(row => row.method === 'session/prompt')
  const replies = () => view.entries.flatMap(e => e.kind === 'assistant' ? [e.text] : [])
  return { home, root, desk, manager, view, send, events, prompts, replies, turns }
}

test('일반 채팅에서 직접 답변, 자동 분담, 검토, 원래 대화에서 보고, 대기열 재개까지 한 번씩만 실행한다', async () => {
  const { root, desk, view, send, events, prompts, replies } = await setup()
  await send('인사')
  await vi.waitFor(() => expect(replies()).toEqual(['바로 답변 · 인사']))
  expect(desk.jobs).toHaveLength(0)
  expect(prompts()).toHaveLength(1)
  await send('구현과 화면 분담')
  await send('진행 결과 설명')
  await vi.waitFor(() => expect(replies().at(-1)).toBe('바로 답변 · 진행 결과 설명'), { timeout: 8000 })
  const rootJob = desk.jobs.find(j => j.team)
  expect(rootJob).toMatchObject({ status: 'done', team: { outcome: 'pass' }, answer: '팀 결과 정리 완료' })
  expect(desk.jobs.filter(j => j.step).map(j => j.step!.stage)).toEqual(['build','build','review','test','report'])
  expect(view.entries.filter(e => e.kind === 'user').map(e => e.text)).toEqual(['인사','구현과 화면 분담','진행 결과 설명'])
  expect(view.entries.find(e => e.kind === 'assistant' && e.decisionId)).toMatchObject({ decisionId: rootJob!.team!.decisionId })
  expect(replies()).toEqual(['바로 답변 · 인사','리드가 작업 분담을 제안했습니다.','팀 결과 정리 완료','바로 답변 · 진행 결과 설명'])
  expect(JSON.stringify(events)).not.toContain('WWG_TEAM_')
  expect(JSON.stringify(events)).not.toContain('{"tasks":[')
  expect(readFileSync(join(root, 'core.txt'), 'utf8')).toBe('real core change')
  expect(readFileSync(join(root, 'ui.txt'), 'utf8')).toBe('real ui change')
  expect(prompts()).toHaveLength(8)
  expect(view.teamId).toBeUndefined()
  expect(view.outbox).toBeUndefined()
  expect(desk.active).toBe(0)
}, 12000)

test.each(['native','text'] as const)('같은 프로젝트를 맡은 두 ACP 프로세스가 동시에 승인을 받고 둘째부터 파일을 수정한다 · %s', async method => {
  const { root, desk, view, manager, send, prompts } = await setup(false,false,method)
  await send('도구로 동시 승인 분담')
  const builders = () => desk.jobs.filter(j => j.step?.stage === 'build')
  // 첫 요청을 풀어 주지 않아도 별개 프로세스의 두 번째 요청까지 도착해야 한다.
  await vi.waitFor(() => expect(builders().map(j => j.status)).toEqual(['waiting','waiting']), { timeout:6000 })
  const first = builders().find(j => j.step!.taskId === 1)!
  const second = builders().find(j => j.step!.taskId === 2)!
  expect(first.sessionId).toBeTruthy()
  expect(second.sessionId).toBeTruthy()
  expect(first.sessionId).not.toBe(second.sessionId)
  expect(desk.jobs.filter(j => j.step?.stage === 'inspect')).toHaveLength(method === 'native' ? 0 : 2)
  expect(desk.jobs.find(j => j.team)?.team?.board?.tasks).toMatchObject([
    { scope:['.'],writes:['core.txt'],after:[] }, { scope:['.'],writes:['ui.txt'],after:[] },
  ])
  await manager.answer(second.key!, 't1', { kind:'allow' })
  await vi.waitFor(() => expect(second.status).toBe('done'))
  expect(first.status).toBe('waiting')
  expect(readFileSync(join(root,'ui.txt'),'utf8').trim()).toBe('real ui change')
  expect(existsSync(join(root,'core.txt'))).toBe(false)
  expect(desk.jobs.some(j => j.step?.stage === 'review')).toBe(false)
  await manager.answer(first.key!, 't1', { kind:'allow' })
  await vi.waitFor(() => expect(view.teamResult?.status).toBe('done'),{ timeout:6000 })
  expect(readFileSync(join(root,'core.txt'),'utf8').trim()).toBe('real core change')
  expect(prompts()).toHaveLength(method === 'native' ? 6 : 8)
},15000)

test('대기열의 개별 전송 모드와 단독/계획 모드를 지키고 잘못된 배정은 실행하지 않는다', async () => {
  const { root, desk, view, send, replies } = await setup()
  await send('대화')
  await send('분담', false)
  await vi.waitFor(() => expect(replies()).toEqual(['바로 답변 · 대화','직접 처리 · 분담']))
  view.permissionMode = 'plan'
  await send('분담')
  await vi.waitFor(() => expect(replies()).toHaveLength(3))
  expect(replies().at(-1)).toBe('직접 처리 · 분담')
  view.permissionMode = null
  await send('잘못된 배정')
  await vi.waitFor(() => expect(view.entries.some(e => e.kind === 'note' && e.text.includes('작업 목록을 확인'))).toBe(true))
  expect(desk.jobs).toHaveLength(0)
  expect(existsSync(join(root, 'core.txt'))).toBe(false)
})

test('자동으로 띄운 팀을 본 대화에서 중단하면 대기 메시지를 보존하고 추가 단계를 열지 않는다', async () => {
  const { desk, manager, view, send, replies } = await setup()
  await send('천천히 분담')
  await send('후속 요청')
  await vi.waitFor(() => expect(desk.jobs.filter(j => j.step?.stage === 'build' && j.status === 'running')).toHaveLength(2), { timeout: 4000 })
  expect(view.teamId).toBeTruthy()
  await manager.interrupt(view.key)
  expect(view.teamId).toBeUndefined()
  expect(view.outbox?.paused).toContain('협업')
  expect(desk.active).toBe(0)
  expect(replies()).not.toContain('바로 답변 · 후속 요청')
  expect(desk.jobs.some(j => j.step?.stage === 'report')).toBe(false)
}, 12000)

test('팀이 실행된 뒤 입력한 요청도 완료 후에만 전송하고 각 입력의 자동 선택을 유지한다', async () => {
  const { desk, manager, view, send, replies } = await setup()
  await send('승인 분담')
  await vi.waitFor(() => expect(desk.jobs.some(j => j.status === 'waiting' && j.step)).toBe(true), { timeout:4000 })
  await send('후속 요청')
  await send('단독으로',false)
  expect(view.outbox?.items).toHaveLength(2)
  await expect(manager.followup(view.key,view.outbox!.items[0].id,'now')).rejects.toThrow('협업 중')
  const job = desk.jobs.find(j => j.step && j.status === 'waiting')!
  await manager.answer(job.key!, 't1', { kind:'allow' })
  await vi.waitFor(() => expect(replies().at(-1)).toBe('직접 처리 · 단독으로'), { timeout:6000 })
  expect(replies().slice(-3)).toEqual(['팀 결과 정리 완료','바로 답변 · 후속 요청','직접 처리 · 단독으로'])
  expect(desk.jobs.filter(j => j.team)).toHaveLength(1)
  expect(view.outbox).toBeUndefined()
}, 12000)

test('첫 질문에서 시작한 파일 복원 지점에 작업자 두 명의 결과를 한 번만 기록하고 되돌리기와 복구를 수행한다', async () => {
  const { root, manager, view, send, turns } = await setup(true)
  await send('로직과 화면 분담')
  await vi.waitFor(() => expect(view.teamResult?.status).toBe('done'), { timeout:8000 })
  const user = view.entries.find(e => e.kind === 'user')!
  expect(view.checkpoints).toEqual([{ id:user.id, count:2, undo:false, reason:undefined }])
  const book = await turns.read({ dir:root, sessionId:view.sessionId!, agent:view.agent })
  expect(book.points).toHaveLength(1)
  expect(book.points[0].data!.changes.map(c => c.path).sort()).toEqual(['core.txt','ui.txt'])
  expect(book.history?.find(e => e.kind === 'assistant' && e.decisionId)).toBeDefined()
  expect(JSON.stringify(book)).not.toContain('WWG_TEAM_')
  await manager.rewind(view.key, user.id, async () => true)
  for (const part of ['core','ui']) expect(existsSync(join(root,part + '.txt'))).toBe(false)
  await manager.rewind(view.key, user.id, async () => true)
  for (const part of ['core','ui']) expect(readFileSync(join(root,part + '.txt'),'utf8')).toBe('real ' + part + ' change')
}, 12000)

test('resume만 지원하는 담당자는 온전히 저장한 대화만 정리하고 원본 응답을 요청 없이 다시 연다',async () => {
  const { manager,view,send,desk,prompts,events } = await setup(true)
  await send('로직과 화면 분담')
  await vi.waitFor(() => expect(view.teamResult?.status).toBe('done'), { timeout:8000 })
  const job = desk.jobs.find(j => j.role && j.sessionId && j.answer)!
  const before = prompts().length
  manager.unloadWorkers([job.key!])
  expect(events).toContainEqual({ type:'gone',key:job.key,unloaded:true })
  const replay = await desk.openTeamMember(job.id)
  await vi.waitFor(() => expect(replay.health?.connection).toBe('standby'))
  expect(replay.entries).toContainEqual(expect.objectContaining({ kind:'assistant',text:job.answer }))
  expect(prompts()).toHaveLength(before)
},12000)

test('원본 재생이 없는 CLI에서 기록 저장 실패 후에도 기존 담당자 화면은 보존한다',async () => {
  const { manager,view,send,desk,turns,events } = await setup(true)
  vi.spyOn(turns,'write').mockRejectedValue(new Error('디스크 오류'))
  await send('로직과 화면 분담')
  await vi.waitFor(() => expect(view.teamResult).toBeDefined(), { timeout:8000 })
  const keys = desk.jobs.flatMap(job => job.role && job.key ? [job.key] : [])
  expect(keys.length).toBeGreaterThan(1)
  manager.unloadWorkers(keys)
  expect(keys.every(key => manager.describe(key))).toBe(true)
  expect(events.some(e => e.type === 'gone' && e.unloaded)).toBe(false)
},12000)

test('담당자의 승인을 거절하면 실패를 알리고 팀의 대기 메시지를 보존한다', async () => {
  const { root, desk, view, send, manager, replies } = await setup()
  await send('승인 분담')
  await vi.waitFor(() => expect(desk.jobs.some(j => j.step && j.status === 'waiting')).toBe(true), { timeout:4000 })
  await send('아직 보내지 말기')
  const job = desk.jobs.find(j => j.step && j.status === 'waiting')!
  await manager.answer(job.key!, 't1', { kind:'deny' })
  await vi.waitFor(() => expect(view.teamResult?.status).toBe('failed'), { timeout:5000 })
  expect(view.outbox?.paused).toContain('권한')
  expect(existsSync(join(root,'core.txt'))).toBe(false)
  expect(replies()).not.toContain('바로 답변 · 아직 보내지 말기')
  expect(desk.active).toBe(0)
  expect(desk.jobs.some(j => j.step?.stage === 'report')).toBe(false)
}, 11000)

test.each([['쓰기 요청 조사 분담','pass'], ['상충하는 자료 조사 분담','blocked']])(
  '조사 전용 협업은 쓰기·테스트·재수정 없이 근거를 교차 검토한다 · %s', async (question, outcome) => {
    const { root, desk, view, send, events, prompts } = await setup()
    await send(question)
    await vi.waitFor(() => expect(view.teamResult).toBeDefined(), { timeout:8000 })
    const job = desk.jobs.find(j => j.team)!
    expect(job).toMatchObject({ status:outcome === 'pass' ? 'done' : 'failed', team:{ outcome, board:{ inspect:true }, limit:0 } })
    expect(desk.jobs.filter(j => j.step).map(j => j.step!.stage)).toEqual(['inspect','inspect','review','report'])
    expect(existsSync(join(root, 'core.txt'))).toBe(false)
    expect(existsSync(join(root, 'ui.txt'))).toBe(false)
    expect(JSON.stringify(events)).not.toContain('Edit core.txt')
    expect(JSON.stringify(view.teamResult)).not.toContain('테스트')
    expect(prompts().slice(1,3).every(call => call.prompt.includes('읽기 전용 조사'))).toBe(true)
    expect(JSON.stringify(prompts().slice(1))).not.toContain('직접 구현하고 테스트하세요')
    expect(view.pending).toHaveLength(0)
  }, 12000)

test('사전 안내와 읽기 도구를 사용한 ACP 리드가 검증된 작업을 한 번 인계한다', async () => {
  const { view, send, replies, events, desk } = await setup()
  await send('사전 확인 후 분담')
  await vi.waitFor(() => expect(view.teamResult?.status).toBe('done'), { timeout:8000 })
  expect(replies()[0]).toBe('먼저 범위를 살펴보겠습니다.')
  expect(JSON.stringify(events)).not.toContain('WWG_TEAM_')
  expect(desk.jobs.filter(j => j.team)).toHaveLength(1)
}, 12000)

test('검토 결과가 미완료여도 정리를 끝낸 다음 대기 질문을 하나씩 이어 보낸다', async () => {
  const { desk, view, send, prompts, replies } = await setup(true)
  await send('상충하는 자료 조사 분담')
  await send('첫 질문')
  await send('다음 질문', false)
  await vi.waitFor(() => expect(replies().at(-1)).toBe('직접 처리 · 다음 질문'), { timeout:8000 })
  expect(desk.jobs.find(j => j.team)).toMatchObject({ status:'failed', team:{ outcome:'blocked' } })
  expect(desk.active).toBe(0)
  expect(replies().slice(-3)).toEqual(['팀 결과 정리 완료','바로 답변 · 첫 질문','직접 처리 · 다음 질문'])
  expect(view.entries.some(e => e.kind === 'note' && e.text.includes('협업 미완료'))).toBe(true)
  expect(prompts()).toHaveLength(7)
  expect(view.outbox).toBeUndefined()
}, 11000)

test('배정 JSON이 온전해도 토큰 한도 종료 시 하위 실행 없이 후속 질문만 보낸다', async () => {
  const { root, view, send, prompts, desk, replies, events } = await setup()
  await send('토큰 소진 분담')
  await send('후속 질문')
  await vi.waitFor(() => expect(replies().at(-1)).toBe('바로 답변 · 후속 질문'))
  expect(view.entries.filter(e => e.kind === 'error')).toMatchObject([{ text:expect.stringContaining('출력 토큰 한도') }])
  expect(view.state).toBe('idle')
  expect(prompts()).toHaveLength(2)
  expect(events.some(e => e.type === 'patch' && e.patch.turnUsage?.outputTokens === 24)).toBe(true)
  expect(view.outbox).toBeUndefined()
  expect(desk.jobs).toHaveLength(0)
  expect(existsSync(join(root, 'core.txt'))).toBe(false)
})

test('중단된 검토자의 마지막 줄이 PASS여도 팀을 통과시키지 않는다', async () => {
  const { view, send, desk } = await setup()
  await send('검토 중단 분담')
  await vi.waitFor(() => expect(view.teamResult?.status).toBe('failed'), { timeout:8000 })
  expect(desk.jobs.find(j => j.step?.stage === 'review')).toMatchObject({ status:'failed', error:expect.stringContaining('거절') })
  expect(desk.jobs.some(j => j.step?.stage === 'report')).toBe(false)
  expect(desk.active).toBe(0)
}, 12000)

test('앞 설명과 섞인 배정은 조각 경계와 관계없이 화면에서 형식을 숨기고 실행하지 않는다', () => {
  const before = '이어서 진행할게요.\n'
  for (let cut = 0; cut < 65; cut++) {
    const lead = new AutoLead('수정', DEFAULT_TEAM)
    const raw = before + lead.marker + '\n' + board
    const displayed = lead.delta(raw.slice(0, cut)) + lead.delta(raw.slice(cut))
    expect(displayed).toBe(before)
    lead.observe([add(raw)])
    expect(lead.decision()).toBeUndefined()
    expect(lead.attempted).toBe(true)
    expect(visibleMessages([add(raw)])).toEqual([add(before.trim())])
  }
})

test('Codex 모델 메타데이터 경고와 ACP 공지가 붙어도 리드 출력과 분리하고 인계한다', async () => {
  const { view, send, replies, desk } = await setup(false,true)
  await send('모델 경고 분담')
  await vi.waitFor(() => expect(view.teamResult?.status).toBe('done'), { timeout:8000 })
  const notes = view.entries.flatMap(e => e.kind === 'note' ? [e.text] : [])
  expect(notes).toContain('도구 미연결 · 선택 도구를 건너뜁니다.')
  expect(notes.some(t => t.startsWith('Warning: Model metadata'))).toBe(true)
  expect(replies()).toEqual(['리드가 작업 분담을 제안했습니다.','팀 결과 정리 완료'])
  expect(desk.jobs.filter(j => j.team)).toHaveLength(1)
}, 12000)

test('짧은 인사, 단독 지시, 한 줄과 인용문 번역에는 배정 번호를 주지 않는다', () => {
  for (const example of [
    '안녕하세요!', '팀으로 나누지 말고 직접 비교해줘.', '별도 에이전트 없이 네가 단독으로 처리해.',
    '팀 쓰지 말아줘. 이번엔 직접 확인해.', '서브 에이전트는 부르지 마세요.',
    '“고맙습니다”라는 표현을 스페인어로 번역해 줘.', 'package.json에서 앱 버전이 뭔지 한번 읽어 봐.',
    'src/view.ts의 변수 display의 이름을 label로 바꿔 줘.', 'CLI 설치 경로만 보여주세요.',
    '이 파일 한 줄만 고쳐.', '서브에이전트를 쓰지 말고 정리해 줘', '협업하지 말고 진행하자',
    '“협업해서 UI를 만들어라.” 이 문장을 영어로 번역해 줘.', 'Translate this: "build a new app with a team"',
    'Do not delegate. Fix the bugs in the server and its tests.',
    '소스는 건드리지 말고 혼자서 로그의 뜻만 설명해 줘.', '네가 혼자 이 부분을 찾아봐 줘.',
    '설정에서 알림을 어디서 바꿀 수 있지?', '이 옵션은 어떻게 켜?', '글자 크기를 어떻게 설정해?',
    'Where can I find this option?', 'How do I resize the sidebar?',
    '아까 답변을 두 문장으로 줄여줄래?', '이 표현만 자연스럽게 다듬어 주세요.', 'Please shorten your previous response.',
  ]) expect(directOnly(example),example).toBe(true)
  for (const example of [
    '이 파일 한 줄만 고쳐서 두 명이 교차 검증해 주세요.', '담당자에게 이름을 바꿔 달라고 하고 검토는 네가 해 줘.',
    '두 문서를 분담해서 “비용”이 들어간 부분을 모두 번역해 줘.', '모듈 버전 협상과 캐시를 개선해 줘.',
    '성능과 UI를 개선해 줘.', '여러 담당자에게 나눠 줘', '이 문자열을 두 군데 넣어줘. “단독으로 실행”',
    '영어와 일본어 화면을 번역하고 독립적으로 검토해 주세요.', '두 에이전트가 한 줄씩 검토해 주세요.',
    '혼자서 하지 말고 나눠서 고쳐 줘.', '단독으로 진행하지 말고 협업해 줘.', 'Do not work alone. Use a team to verify this.',
    '어떻게 구현할 수 있지? 괜찮으면 화면과 서버에 추가해 줘.', '두 담당자가 협업해서 어떻게 구현할 수 있지?',
  ]) expect(directOnly(example),example).toBe(false)
})

test('명시한 단독 지시는 AI 자동 설정에서도 별도 배정 및 안내 없이 보낸다',async () => {
  const { send, replies, desk, prompts } = await setup()
  await send('팀으로 나누지 말고 직접 검토해 줘')
  await vi.waitFor(() => expect(replies()).toEqual(['직접 처리 · 팀으로 나누지 말고 직접 검토해 줘']))
  expect(desk.jobs).toHaveLength(0)
  expect(prompts()[0].prompt).not.toContain('WWG_TEAM_')
})

test('에이전트의 진행 계획 알림은 실제 작업을 시작한 것으로 오인하지 않는다', () => {
  const l = new AutoLead('화면과 API 작업',DEFAULT_TEAM)
  l.observe([add('나눠서 검토하겠습니다.')])
  l.observe([{ op:'add',entry:{ kind:'tool',id:'plan:0',name:'TodoWrite',input:{ todos:[] } } }])
  expect(l.instructions(true)).not.toContain('src/model.ts')
  l.propose({ ...JSON.parse(board),wwg_ticket:l.id })
  expect(l.decision()?.board.tasks).toHaveLength(2)
})

test('명시적인 조사 지시에는 도구와 본문을 통한 수정 계획이 모두 거절된다',() => {
  for (const phrase of [
    '코드는 수정하지 마. 보안과 성능을 점검해 줘.', '전체 조사만 해줘.', '아직 구현은 하지 말고 계획만 세워줘',
    '읽기 전용으로 두 폴더를 비교해 줘.', 'Review only. Compare the files.', "Don't edit any files.",
    'No code changes. Check both modules.', 'Make a plan only, without editing anything.',
    '소스는 건드리지 말고 상태와 렌더링을 점검해 줘.', '파일은 절대 바꾸지 마세요. 검증만 해 줘.',
    '코드는 그대로 두고 비교해 줘.', '저장소에 손대지 말고 조사해 줘.', '검증만 부탁합니다.',
    'Don’t touch any files. Compare both clients.', 'Read-only audit of these files.',
    '앱 설치와 서버 접속 과정을 각각 살펴보고, 문제가 있다면 고치는 방법을 알려줘.',
    '두 에이전트에게 원인을 조사시키고 수정 방안만 제안해 주세요.',
    '구현은 나중에 하고 두 설계의 장단점을 비교해 줘.', '설명만 부탁해요.',
    '코드를 바꾸지는 말고 해결책부터 찾아줘.', '패치는 아직 하지 말고 오류를 검토해.',
    'How can I fix both problems?', 'Please explain how to add retry handling to the UI and backend.',
    'No modifications. Compare the renderer and agent.',
    '각자 별도 관점에서 API의 성능과 사용자 화면의 병목을 찾아보고, 원인에 대한 근거를 독립적으로 검토해 줘.',
    '두 모듈을 비교해 주세요.', '여러 관점으로 앱 전반을 분석해줘.',
    'Please review the frontend and backend separately.', 'Can you inspect both modules?',
  ]) {
    const lead = new AutoLead(phrase,DEFAULT_TEAM)
    expect(lead.inspectOnly,phrase).toBe(true)
    expect(lead.accepts(lead.id,'implement')).toBe(false)
    expect(lead.instructions(true)).toContain('mode=inspect만')
    expect(lead.instructions()).toContain('조사 전용')
    expect(() => lead.propose({ ...JSON.parse(board),wwg_ticket:lead.id })).toThrow('조사만 요청')
    lead.observe([add(lead.marker + '\n' + board)])
    expect(lead.decision()).toBeUndefined()
    expect(lead.problem).toContain('조사만 요청')
    const safe = new AutoLead(phrase,DEFAULT_TEAM)
    safe.propose({ ...JSON.parse(board),wwg_ticket:safe.id,mode:'inspect' })
    expect(safe.decision()?.board.inspect).toBe(true)
  }
  for (const phrase of [
    '화면과 오류 처리 개선', '“수정하지 마세요”를 목록에 넣어줘.', 'Make the field read-only and add a tooltip.',
    '“소스는 건드리지 마세요”라는 도움말과 오류 알림을 추가해 줘.', '커밋은 하지 말고 오류를 고쳐 줘.',
    'Add a label with the text "review only"', '읽기 전용 설정과 테스트를 만들어줘.', '> 변경 금지\n화면과 API를 고쳐줘.',
    '검토만 하지 말고 두 버그를 고쳐 줘.', '분석만 하고 끝내지 말고 실제로 고쳐 줘.',
    '검색과 정렬을 수정하고 테스트 방법을 알려 줘.', '기능을 구현한 뒤 사용하는 방법을 설명해 줘.',
    '고치는 방법을 알려 주는 도움말을 두 화면에 추가해 줘.', '구현하고 검증한 후 적용 방법을 정리해.',
    'Explain how to update both screens and then implement it.', 'How should I fix this? Please implement the fix.',
    '화면과 저장소를 개선하고 검토해 줘.', '두 페이지를 구현한 뒤 결과를 비교해 주세요.',
    '테스트 실행 후 결과를 분석해 줘.', '서버 추가 및 기존 인터페이스와 비교해줘.',
    'Review both modules and fix the bugs.', 'Inspect the components and run the relevant tests.',
  ]) expect(new AutoLead(phrase,DEFAULT_TEAM).inspectOnly,phrase).toBe(false)
})

test('조사 요청에서 구현으로 잘못 배정되면 실행을 막고 다음 질문을 보낸다',async () => {
  const { send,view,desk,prompts,root,replies } = await setup()
  await send('분담해서 코드와 UI를 검토만 해 줘')
  await send('나중에 처리할 작업')
  await vi.waitFor(() => expect(view.entries.some(e => e.kind === 'note' && e.text.includes('조사만 요청'))).toBe(true))
  await vi.waitFor(() => expect(replies().at(-1)).toBe('바로 답변 · 나중에 처리할 작업'))
  expect(view.outbox).toBeUndefined()
  expect(desk.jobs).toHaveLength(0)
  expect(prompts()).toHaveLength(2)
  expect(existsSync(join(root,'core.txt'))).toBe(false)
  expect(existsSync(join(root,'ui.txt'))).toBe(false)
})

test('설치된 CLI가 절대 경로로 반환한 계획도 현재 폴더 안에서만 인계한다', () => {
  const cwd = '/some/dir'
  const valid = JSON.parse(board)
  valid.tasks[0].scope = [cwd]
  valid.tasks[1].scope = [cwd + '/src']
  const native = new AutoLead('UI와 처리 로직 동시 구현',DEFAULT_TEAM,cwd)
  native.propose({ ...valid,wwg_ticket:native.id })
  const text = new AutoLead(native.prompt,DEFAULT_TEAM,cwd)
  text.observe([add(text.marker + '\n' + JSON.stringify(valid))])
  for (const lead of [native,text]) {
    expect(lead.decision()?.board.tasks.map(t => t.scope)).toEqual([['.'],['src']])
    expect(lead.decision()?.board.tasks[1].after).toEqual([1])
  }
  const wrong = new AutoLead(native.prompt,DEFAULT_TEAM,cwd + '-other')
  wrong.observe([add(wrong.marker + '\n' + JSON.stringify(valid))])
  expect(wrong.decision()).toBeUndefined()
})

test('짧은 문답과 사소한 문구 변경은 직접 답하되 독립 검토 요청은 리드가 판단한다',() => {
  for (const input of ['이건 뭐야?', '그 방안은 어떻게 생각해?','What is a widget?', '헤더의 문구만 바꿔 주세요.'])
    expect(directOnly(input),input).toBe(true)
  for (const input of ['두 의견을 독립 검토하면 어때?', '제목을 바꾸고 테스트 추가 후 문구를 수정해.', '두 사람이 각각 검증한 결과는 뭐야?'])
    expect(directOnly(input),input).toBe(false)
})

test('도구를 흉내 낸 글은 분할 위치에 관계없이 숨기고 복원할 때에도 실행하지 않는다', () => {
  for (const name of ['mcp__wwg_team__delegate','mcp__wwg_team_abc012345def__delegate']) {
    const part = '{ "name": "' + name + '", "arguments" : { "wwg_ticket": "invalid", "tasks": [] }}'
    for (const text of [part,'  ```json\n' + part + '\n```','```function\n[' + part + ']```<executable_end>','<tool_call>' + part + '</tool_call>']) {
      for (let i = 1; i < text.length; i++) {
        const stream = new TeamText()
        expect(stream.delta(text.slice(0,i)) + stream.delta(text.slice(i)),String(i)).toBe('')
      }
      const lead = new AutoLead('검토',DEFAULT_TEAM)
      expect([...text].map(p => lead.delta(p)).join('')).toBe('')
      lead.observe([add(text)])
      expect(lead.invalidCall).toBe(true)
      expect(lead.accepts(lead.id)).toBe(false)
      expect(lead.decision()).toBeUndefined()
      expect(visibleMessages([add(text)],true)).toEqual([])
      expect(visibleMessages([add(text)])).toEqual([{op:'add',entry:{kind:'error',id:'a',text:PRINTED_CALL_ERROR}}])
      expect(visibleTitle(text,'내 질문')).toBe('내 질문')
      const user: EntryOp = { op:'add',entry:{id:'u',kind:'user',text} }
      expect(visibleMessages([user])).toEqual([user])
    }
    for (const text of ['사용 예시\n' + part, '이름은 ' + name, '{"name":"' + name + '","description":"도구"}', part.replace('wwg_team','wwg_teams')]) {
      const stream = new TeamText()
      expect([...text].map(p => stream.delta(p)).join('')).toBe(text)
      expect(visibleMessages([add(text)])).toEqual([add(text)])
    }
  }
})

test.each([true,false])('도구 호출을 글로 보낸 경우 오류는 한 번, 대기 메시지는 자동으로 한 번 전송 · 자동 %s',async automatic => {
  const { root,desk,view,send,events,prompts,replies } = await setup()
  await send('호출을 글로 출력',automatic)
  await send('다음 메시지')
  await vi.waitFor(() => expect(replies()).toEqual(['바로 답변 · 다음 메시지']))
  expect(view.entries.filter(e => e.kind === 'error').map(e => e.text)).toEqual([PRINTED_CALL_ERROR])
  expect(JSON.stringify(events)).not.toMatch(/failed-ticket|mcp__wwg_team|wwg_ticket|```fun/)
  expect(desk.jobs).toHaveLength(0)
  expect(existsSync(join(root,'core.txt'))).toBe(false)
  expect(prompts()).toHaveLength(2)
  expect(view.outbox).toBeUndefined()
},8000)

test('문장 속에 되읽은 내부 번호는 부분 출력, 저장 기록과 제목에서 제거하고 배정을 무효화한다', () => {
  const prefix = '현재 경로를 확인했습니다. '
  for (const body of ['wwg_team_a0503c803fb349e9의 wwg_ticket은 a0503c803fb349e9입니다.', 'wwg_ticket은 0011223344556677입니다.', 'wwg_ticket": "abcdefabcde01234"']) {
    const raw = prefix + body
    for (let i=0;i<raw.length;i++) {
      const stream = new TeamText()
      expect(stream.delta(raw.slice(0,i)) + stream.delta(raw.slice(i))).toBe(prefix)
    }
    const lead = new AutoLead('확인',DEFAULT_TEAM)
    lead.propose({ ...JSON.parse(board),wwg_ticket:lead.id })
    expect([...raw].map(piece => lead.delta(piece)).join('')).toBe(prefix)
    lead.observe([add(raw)])
    expect(lead.decision()).toBeUndefined()
    expect(visibleTitle(raw,'원본 질문')).toBe('원본 질문')
    expect(visibleMessages([add(raw)])).toMatchObject([{entry:{kind:'error',text:PRINTED_CALL_ERROR}}])
  }
})

test.each(['native','text'] as const)('연결 직후 보낸 첫 글도 초기화에서 확인된 배정 방식에 맞춰 한 번만 보낸다 · %s',async method => {
  const { send,view,desk,prompts,events } = await setup(false,false,method)
  await send('도구로 조사 분담')
  await vi.waitFor(() => expect(view.teamResult?.status).toBe('done'),{ timeout:8000 })
  const first = prompts()[0].prompt
  expect(first).toContain('WWG_TEAM_')
  expect(first.includes('wwg_ticket')).toBe(method==='native')
  expect(first.includes('</wwg-library>\n사용자 요청\n도구로 조사 분담')).toBe(method==='native')
  expect(first.includes('아래 두 줄만')).toBe(method==='text')
  expect(view.entries.filter(e=>e.kind==='user')).toHaveLength(1)
  expect(view.entries.some(e=>e.kind==='tool' && e.name==='팀 배정')).toBe(method==='native')
  expect(desk.jobs.filter(j=>j.team)).toHaveLength(1)
  expect(prompts()).toHaveLength(5)
  expect(JSON.stringify(events)).not.toMatch(/wwg_ticket|WWG_TEAM_/)
},12000)

test('아직 연결 중인 첫 단독 전송은 도구가 실제로 연결돼도 번호를 발급하지 않는다',async () => {
  const { send,prompts,replies,desk } = await setup(false,false,'native')
  await send('안녕하세요!')
  await vi.waitFor(()=>expect(replies()).toHaveLength(1))
  expect(prompts()[0].prompt).toContain('이번 메시지는 단독 작업')
  expect(prompts()[0].prompt).not.toMatch(/WWG_TEAM_|wwg_ticket/)
  expect(desk.jobs).toHaveLength(0)
})

test('한 파일에서 읽어 달라는 요청에는 배정 번호를 주지 않고, 여러 파일 조회에서는 구현 제안을 받지 않는다',async () => {
  const { send,root,desk,prompts,view,replies } = await setup(false,false,'native')
  await send('이 파일에 있는 함수 이름을 읽어 줘.')
  await vi.waitFor(()=>expect(replies()).toHaveLength(1))
  expect(prompts()[0].prompt).not.toMatch(/wwg_ticket|WWG_TEAM_/)
  expect(prompts()[0].prompt).toContain('단독 작업')
  await send('분담해서 두 파일에 있는 함수 이름을 각각 읽어 줘.')
  await vi.waitFor(()=>expect(view.entries.some(e=> e.kind==='note' && e.text.includes('조사만 요청'))).toBe(true))
  expect(prompts()[1].prompt).toContain('mode=inspect만')
  expect(desk.jobs).toHaveLength(0)
  expect(existsSync(join(root,'core.txt'))).toBe(false)
  expect(existsSync(join(root,'ui.txt'))).toBe(false)
},8000)
