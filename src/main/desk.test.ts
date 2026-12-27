import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { DESKTOP, type JobInput } from '../shared/desk'
import type { SessionView } from '../shared/types'
import { Desk } from './desk'

const roots: string[] = []
afterEach(() => { for (const p of roots.splice(0)) rmSync(p, { recursive: true, force: true }) })
const incomingRow: JobInput = { agent: DESKTOP, prompt: '보고서 작성', model: 'auto', effort: 'high', environment: 'web', files: [], worktree: false }
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'wwg-desk-'))
  roots.push(root)
  const views: SessionView[] = []
  const manager = {
    open: vi.fn(async () => {
      const view = { key: 'k' + views.length, state: 'idle', tasks: [], entries: [] } as unknown as SessionView
      views.push(view)
      return view
    }),
    models: vi.fn(async () => []), setModel: vi.fn(async () => {}), setEffort: vi.fn(async () => {}),
    send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}),
  }
  let now = Date.now()
  const deps = { root, manager, agents: () => ['acp'], folders: () => [root], notify: vi.fn(), emit: vi.fn(), now: () => now }
  return { root, manager, desk: new Desk(deps), deps, views, pass: (n: number) => { now += n } }
}

test('여섯 작업 한도, 검증 실패와 수신 중복 방지', async () => {
  const { root, desk } = setup()
  expect(() => desk.dispatch(root, [incomingRow, { ...incomingRow, agent: 'bad' }])).toThrow()
  expect(() => desk.dispatch('/other', [incomingRow])).toThrow()
  expect(() => desk.dispatch(root, [{ ...incomingRow, prompt: '  ' }])).toThrow()
  expect(desk.jobs).toHaveLength(0)
  const jobs = desk.dispatch(root, Array(6).fill(incomingRow))
  expect(desk.active).toBe(6)
  expect(() => desk.dispatch(root, [incomingRow])).toThrow()
  const results = await Promise.all([desk.poll(0, []), desk.poll(0, [])])
  expect(results.map((v) => v.new_tasks.length)).toEqual([6, 0])
  expect(JSON.stringify(results)).not.toContain(root)
  expect(new Set(jobs.map((j) => j.id)).size).toBe(6)
  expect(() => desk.remove(jobs[0].id)).toThrow()
})

test('질문 대기만 남으면 잠자기 허용, 답변과 추가 지시는 확인될 때까지 다시 읽는다', async () => {
  const { root, desk, pass, deps } = setup()
  const [a, b] = desk.dispatch(root, [incomingRow, incomingRow])
  await desk.poll(0, [])
  desk.report(a.id, 'question', '언어는?')
  expect(desk.desktopRunning).toBe(true)
  await desk.control(b.id, 'cancel')
  expect(desk.desktopRunning).toBe(false)
  pass(700000)
  desk.sweep()
  expect(a.status).toBe('waiting')
  await desk.control(a.id, 'answer', '한국어')
  await desk.control(a.id, 'extra', '목차 포함')
  const first = (await desk.poll(0, [])).control_events
  expect(first.map((c) => c.kind)).toEqual(['cancel', 'answer', 'extra'])
  expect((await desk.poll(0, [])).control_events).toEqual(first)
  expect((await desk.poll(0, first.map((v) => v.id))).control_events).toEqual([])
  expect(() => desk.report(b.id, 'reply', '지연된 응답')).toThrow()
  desk.report(a.id, 'reply', '완료', 'm', 'high')
  expect(new Desk(deps).get(a.id)).toMatchObject({ status: 'done', usedModel: 'm', usedEffort: 'high' })
  pass(31 * 86400000)
  desk.sweep()
  expect(desk.jobs).toHaveLength(0)
})

test('긴 대기를 깨우고 10분간 소식이 없는 실행만 구별한다', async () => {
  const { root, desk, pass } = setup()
  const incoming = desk.poll(2, [])
  const [a] = desk.dispatch(root, [incomingRow])
  expect((await incoming).new_tasks[0].task_id).toEqual(a.id)
  const [b] = desk.dispatch(root, [incomingRow])
  pass(600010)
  desk.sweep()
  expect([a.status, b.status]).toEqual(['stale', 'queued'])
})

test('상위 응답 뒤에도 하위 세션이 실행 중이면 마지막 종료까지 추가 지시를 보류한다', async () => {
  const { root, desk, views, manager } = setup()
  const [job] = desk.dispatch(root, [{ ...incomingRow, agent:'acp', model:'' }])
  await vi.waitFor(() => expect(manager.send).toHaveBeenCalledOnce())
  const view = views[0]
  view.subagents = [{ key:'sub', sessionId:'child', agent:'codex', title:'조사', state:'running', startedAt:1 }]
  await desk.control(job.id, 'extra', '다음 요청')
  desk.result(view.key)
  expect(manager.send).toHaveBeenCalledOnce()
  view.subagents[0].state = 'requires_action'
  const notify = () => desk.observe({ type:'patch', key:view.key, patch:{ subagents:view.subagents } })
  notify()
  expect(manager.send).toHaveBeenCalledOnce()
  view.subagents[0].state = 'idle'
  notify()
  notify()
  expect(manager.send).toHaveBeenCalledTimes(2)
  desk.result(view.key)
  expect(job.status).toBe('done')
})

test.each(['HTTP 503 서비스 오류','일시 오류','토큰 생성이 중단됨'])('로컬 작업의 앞선 차례가 실패해도 별도로 대기시킨 추가 지시는 한 번만 보낸다 · %s', async reason => {
  const { root, desk, views, manager } = setup()
  const [job] = desk.dispatch(root,[{ ...incomingRow, agent:'acp', model:'' }])
  await vi.waitFor(() => expect(manager.send).toHaveBeenCalledOnce())
  const view = views[0]
  view.entries.push({ kind:'assistant', id:'old', text:'실패 전 출력' })
  view.tasks = [{ id:'build', kind:'bash', description:'검사', status:'running' }]
  await desk.control(job.id,'extra','다음 질문')
  desk.result(view.key,reason + ' API_KEY=secret-test')
  expect(manager.send).toHaveBeenCalledOnce()
  expect(job.status).toBe('running')
  view.tasks = []
  for (let i = 0; i < 2; ++i) desk.observe({ type:'patch', key:view.key, patch:{ tasks:[] } })
  expect(manager.send).toHaveBeenCalledTimes(2)
  expect(manager.send).toHaveBeenLastCalledWith(view.key,'다음 질문')
  view.entries.push({ kind:'assistant', id:'reply', text:'두 번째 답변' })
  desk.result(view.key)
  expect(job).toMatchObject({ status:'done', answer:'두 번째 답변' })
  expect(JSON.stringify(job)).not.toContain('secret-test')
})

test.each(['HTTP 401','HTTP 403','HTTP 429','작업을 중단했습니다.','CLI가 종료되었습니다.'])('계정·권한·중단 문제에는 로컬 추가 지시를 기록에 보존하고 전달하지 않는다 · %s', async reason => {
  const { root, desk, views, manager } = setup()
  const [job] = desk.dispatch(root,[{ ...incomingRow, agent:'acp', model:'' }])
  await vi.waitFor(() => expect(manager.send).toHaveBeenCalledOnce())
  await desk.control(job.id,'extra','보존할 질문')
  desk.result(views[0].key,reason)
  expect(job.status).toBe('failed')
  expect(job.updates.some(u => u.kind === 'extra' && u.text === '보존할 질문')).toBe(true)
  expect(manager.send).toHaveBeenCalledOnce()
})

test('같은 CLI도 서로 다른 실행으로 두고 추가 지시, 취소와 결과를 분리한다', async () => {
  const { root, desk, views, manager } = setup()
  const local = { ...incomingRow, agent: 'acp', model: 'custom', worktree: true }
  const [a, b] = desk.dispatch(root, [local, { ...local, prompt: '다른 작업' }])
  await vi.waitFor(() => expect(manager.send).toHaveBeenCalledTimes(2))
  expect(manager.setModel).toHaveBeenCalledWith('k0', 'custom')
  expect(manager.setEffort).toHaveBeenCalledWith('k1', 'high')
  await desk.control(a.id, 'extra', '추가 요청')
  await desk.control(b.id, 'cancel')
  expect(manager.interrupt).toHaveBeenCalledWith('k1')
  views[0].state = 'requires_action'
  desk.observe({ type: 'patch', key: 'k0', patch: { state: 'requires_action' } })
  expect(a.status).toBe('waiting')
  views[0].state = 'idle'
  desk.result('k0')
  expect(manager.send).toHaveBeenLastCalledWith('k0', '추가 요청')
  views[0].entries.push({ kind: 'assistant', id: '1', text: '답변' })
  desk.result('k0')
  expect(a).toMatchObject({ status: 'done', answer: '답변' })
  expect(b.status).toBe('canceled')
})

test('선택한 파일만 스냅샷으로 전송하고 반환 파일 이름을 디스크 경로로 쓰지 않는다', async () => {
  const { root, desk } = setup()
  const path = join(root, '요청.txt')
  writeFileSync(path, '요청')
  const [file] = desk.files.pick([path])
  expect(() => desk.dispatch(root, [{ ...incomingRow, files: [path] }])).toThrow()
  const [j] = desk.dispatch(root, [{ ...incomingRow, files: [file.id] }])
  await desk.poll(0, [])
  writeFileSync(path, '바뀜')
  expect(desk.files.bytes(j.id, j.files[0]).toString()).toBe('요청')
  const artifact = desk.upload(j.id, '../../요청.txt', Buffer.from('결과'))
  expect(artifact.name).toEqual('요청.txt')
  expect(desk.files.bytes(j.id, artifact).toString()).toBe('결과')
})

test('저장한 역할은 같은 CLI에서도 별도 지침으로 위임하고 이전 기록에 영향을 주지 않는다', async () => {
  const { desk, deps, root, manager } = setup()
  const [plan, build] = desk.roles
  desk.saveRoles([plan, build])
  const board = new Desk(deps)
  const batch = board.dispatch(root, [plan, build].map((r) => ({ ...incomingRow, role: r.id, agent: r.agent, model: '', effort: '' })))
  board.saveRoles([])
  await vi.waitFor(() => expect(manager.send).toHaveBeenCalledTimes(2))
  for (const [i, role] of [plan, build].entries()) {
    expect(manager.open).toHaveBeenCalledWith(root, null, 'acp', { worktree: false, delegated: true })
    expect(manager.send).toHaveBeenCalledWith('k' + i, expect.stringContaining(role.instructions))
    expect(batch[i].roleName).toBe(role.name)
  }
  expect(() => board.saveRoles([plan, plan])).toThrow()
  // Claude도 다른 CLI처럼 역할 모델로 지정할 수 있다
  expect(() => board.saveRoles([{ ...plan, model: 'anthropic/claude' }])).not.toThrow()
  expect(() => board.dispatch(root, [{ ...incomingRow, role: 'plan' }])).toThrow()
})

test('ChatGPT 앱은 답변이 끝난 대화만 이어서 이전 질문과 답변을 전달한다', async () => {
  const { desk, deps } = setup()
  const a = desk.chat(DESKTOP, undefined, '질문 A', [])
  const b = desk.chat(DESKTOP, undefined, '질문 B', [])
  expect(() => desk.chat(DESKTOP, a.thread, '중복', [])).toThrow()
  expect((await desk.poll(0, [])).new_tasks.map((t) => t.prompt)).toEqual(['질문 B', '질문 A'])
  desk.report(a.id, 'question', '확인?')
  await desk.control(a.id, 'answer', '네')
  desk.report(a.id, 'reply', '답변 A')
  desk.report(b.id, 'reply', '답변 B')
  const reload = new Desk(deps)
  reload.chat(DESKTOP, a.thread, '후속', [])
  const [next] = (await reload.poll(0, [])).new_tasks
  expect(next.conversation_id).toEqual(a.thread)
  expect(next.recent_messages?.map((m) => m.text)).toEqual(['질문 A','확인?','네','답변 A'])
})

test('데스크톱 STDIO에서 위임 승인, 결과, 일반 세션과의 격리, 재접속, 해제까지 검증한다', async () => {
  const { DesktopLink } = await import('./desktop-link')
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js')
  const { existsSync, readFileSync, statSync } = await import('node:fs')
  const { desk, manager, views } = setup()
  const dir = mkdtempSync(join(tmpdir(), 'd-'))
  roots.push(dir)
  const env = { PATH: dir + ':/usr/bin:/bin', HOME: dir }
  // 테스트 안에서만 동작하는 설정 저장소. 실제 ChatGPT 설정 파일은 열지 않는다.
  const { symlinkSync } = await import('node:fs')
  symlinkSync(process.execPath, join(dir, 'node'))
  writeFileSync(join(dir, 'codex'), [
    '#!/bin/sh',
    'case "$2" in',
    'get) if [ -f entry ]; then cat entry; else echo "No MCP server named \'wwg_desktop\' found." >&2; exit 1; fi ;;',
    'add) printf \'{"enabled":true,"transport":{"type":"stdio","command":"%s","args":["%s"]}}\' "$5" "$6" >entry ;;',
    'remove) unlink entry ;;', 'esac',
  ].join('\n'), { mode: 0o700 })
  const approve = vi.fn(async (_summary: string) => false)
  const config = { dir, env, desk, approve, notify: vi.fn() }
  const link = new DesktopLink(config)
  const second = new DesktopLink(config)
  const client = new Client({ name: 'test', version: '1' })
  const tool = async (name: string, args: Record<string,unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args })
    if (r.isError) throw new Error('거절')
    return JSON.parse((r.content as { text: string }[])[0].text)
  }
  try {
    await link.change('connect')
    expect(link.snapshot()).toMatchObject({ enabled: true, registered: true, issue: '', lastContact: 0 })
    expect(statSync(join(dir, 'wwg.sock')).mode & 0o077).toBe(0)
    const script = join(dir, 'wwg.cjs')
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [script], env }))
    const all = await client.listTools()
    expect(all.tools.map((t) => t.name)).toEqual(expect.arrayContaining(['poll_tasks','dispatch_tasks','list_targets']))
    for (const retired of ['get_task', 'send_to_app', 'cancel_request', 'answer_followup']) {
      expect(all.tools.some((t) => t.name === retired)).toBe(false)
    }
    const targets = await tool('list_targets')
    const task = { project_id: targets.projects[0].project_id, tasks: [{ role_id: 'review', prompt: '테스트 요청' }] }
    await expect(tool('dispatch_tasks', task)).rejects.toThrow()
    expect(manager.open).not.toHaveBeenCalled()
    expect(approve).toHaveBeenCalledWith(expect.stringContaining('테스트 요청'))
    approve.mockResolvedValue(true)
    await expect(tool('dispatch_tasks', { ...task, project_id: 'nonexistent' })).rejects.toThrow()
    const { task_ids } = await tool('dispatch_tasks', task)
    await vi.waitFor(() => expect(manager.send).toHaveBeenCalledTimes(1))
    views[0].entries.push({ kind: 'assistant', id: '1', text: '검토 완료' })
    desk.result('k0')
    expect((await tool('get_task_status', { task_id: task_ids[0] })).answer).toEqual('검토 완료')
    const [secret] = desk.dispatch(config.desk.targets().folders[0], [{ ...incomingRow, agent: 'acp' }])
    const incoming = desk.chat(DESKTOP, undefined, '수신용', [])
    expect((await tool('poll_tasks', { wait_seconds: 0 })).new_tasks.map((j: any) => j.task_id)).toEqual([incoming.id])
    await expect(tool('get_task_status', { task_id: secret.id })).rejects.toThrow()
    await expect(tool('reply_to_app', { task_id: secret.id, answer: '다른 연결' })).rejects.toThrow()
    await tool('reply_to_app', { task_id: incoming.id, answer: '처리 완료' })
    expect(incoming.answer).toBe('처리 완료')
    expect(readFileSync(join(dir, 'catalog.json'), 'utf8')).not.toContain('테스트 요청')
    link.close()
    expect((await client.listTools()).tools.length).toEqual(all.tools.length)
    await expect(tool('list_targets')).rejects.toThrow()
    await second.restore()
    expect((await tool('get_current_user')).connected).toBe(true)
    await second.change('remove')
    expect(existsSync(join(dir, 'entry'))).toBe(false)
    expect(existsSync(join(dir, 'enabled'))).toBe(false)
    writeFileSync(join(dir, 'entry'), '{"transport":{"type":"http"}}')
    await second.change('connect')
    expect(second.snapshot().issue).toContain('다른 서버')
    expect(readFileSync(join(dir, 'entry'), 'utf8')).toContain('http')
  } finally { await client.close(); link.close(); second.close() }
})

test('기존 묶음에서 선택한 작업만 새 대화의 배경으로 이어 간다', async () => {
  const { desk, deps } = setup()
  const [a, b] = desk.dispatch(deps.root, [incomingRow, { ...incomingRow, prompt: '다른 역할' }])
  await desk.poll(0, [])
  expect(() => desk.chat(DESKTOP, a.id, '아직 실행 중', [])).toThrow()
  desk.report(a.id, 'reply', '첫 결과')
  desk.report(b.id, 'reply', '다른 결과')
  const loaded = new Desk(deps)
  const follow = loaded.chat(DESKTOP, a.id, '검토', [], [{name: '사진.png', bytes: new Uint8Array([1, 2])}])
  expect(follow.thread).toBe(a.id)
  expect(follow.files[0].size).toBe(2)
  const next = (await loaded.poll(0, [])).new_tasks[0]
  expect(next.recent_messages?.map((m) => m.text)).toEqual([incomingRow.prompt, '첫 결과'])
  loaded.report(follow.id, 'reply', '두 번째 답변')
  loaded.chat(DESKTOP, a.id, '재검토', [])
  expect((await loaded.poll(0, [])).new_tasks[0].recent_messages?.map((m) => m.text))
    .toEqual([incomingRow.prompt, '첫 결과', '검토', '두 번째 답변'])
})

const request = { type: 'generateImage', prompt: '보라색 유리', ratio: 'square' } as const
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')

test('이미지 생성은 원격 작업에서 격리하고 같은 대화의 결과만 명시적으로 수정에 사용한다', async () => {
  const { deps, pass } = setup()
  const generateImage = vi.fn(async () => image)
  const desk = new Desk({ ...deps, generateImage })
  const first = desk.generate({ ...request, reference: { name: 'ref.png', bytes: image } })
  expect(desk.imageCount).toBe(1)
  expect(() => desk.generate({ ...request, thread: first.thread })).toThrow('생성 중')
  expect(() => desk.dispatch(deps.root, [{ ...incomingRow, agent: '@image' }])).toThrow()
  await vi.waitFor(() => expect(first.status).toBe('done'))
  expect(desk.imageCount).toBe(0)
  expect(first.artifacts).toHaveLength(1)
  expect(desk.files.bytes(first.id, first.artifacts[0])).toEqual(image)
  expect(desk.files.bytes(first.id, first.files[0])).toEqual(image)
  expect((await desk.poll(0, [])).new_tasks).toHaveLength(0)
  expect(() => desk.inbox(first.id)).toThrow()
  const reference = { job: first.id, file: first.artifacts[0].id }
  const other = desk.generate(request)
  await vi.waitFor(() => expect(other.status).toBe('done'))
  expect(() => desk.generate({ ...request, thread: other.thread, reference })).toThrow('이 대화')
  const edit = desk.generate({ ...request, thread: first.thread, reference })
  await vi.waitFor(() => expect(edit.status).toBe('done'))
  expect(edit.files).toHaveLength(1)
  expect(generateImage).toHaveBeenLastCalledWith({ prompt: request.prompt, ratio: 'square', reference: image }, expect.any(AbortSignal), expect.any(Function), expect.any(Function))
  expect(new Desk({ ...deps, generateImage }).get(first.id).artifacts).toEqual(first.artifacts)
  pass(31 * 86400000)
  desk.sweep()
  expect(desk.jobs).toHaveLength(0)
  expect(() => desk.files.bytes(first.id, first.artifacts[0])).toThrow()
})

test('생성 작업을 멈추면 나중에 결과가 와도 취소 상태를 유지하고 이미지 파일을 쓰지 않는다', async () => {
  const { deps } = setup()
  let finish!: (v: Buffer) => void
  const desk = new Desk({ ...deps, generateImage: (_, signal, started) => {
    started()
    return new Promise(resolve => { finish = v => { expect(signal.aborted).toBe(true); resolve(v) } })
  } })
  const j = desk.generate(request)
  expect(j.status).toBe('running')
  await expect(desk.control(j.id, 'extra', '추가')).rejects.toThrow()
  await desk.control(j.id, 'cancel')
  finish(image)
  await Promise.resolve()
  expect(desk.active).toBe(0)
  expect(desk.imageCount).toBe(0)
  expect(j.status).toBe('canceled')
  expect(j.artifacts).toEqual([])
})

test('깨진 파일이나 크기 제한 초과는 요청 전에 거절하고 생성 실패 후에는 다음 작업을 허용한다', async () => {
  const { deps } = setup()
  const generateImage = vi.fn(async () => { throw new Error('로그인 필요') })
  const desk = new Desk({ ...deps, generateImage })
  for (const bytes of [Buffer.from('broken'), Buffer.alloc(8388609)]) {
    expect(() => desk.generate({ ...request, reference: { name: 'test.png', bytes } })).toThrow()
  }
  expect(generateImage).not.toHaveBeenCalled()
  const j = desk.generate(request)
  await vi.waitFor(() => expect(j.status).toBe('failed'))
  expect(j.error).toContain('로그인')
  expect(desk.imageCount).toBe(0)
  expect(desk.active).toBe(0)
  expect(desk.generate({ ...request, thread: j.thread }).thread).toBe(j.thread)
})

test('앱을 종료하면 진행 중인 이미지 작업을 취소로 저장하고 다시 열어도 재전송하지 않는다', () => {
  const { deps } = setup()
  const generateImage = vi.fn((_input: unknown, signal: AbortSignal) => new Promise<Buffer>((_, reject) => {
    signal.addEventListener('abort', () => reject(new Error('중단됨')), { once: true })
  }))
  const desk = new Desk({ ...deps, generateImage })
  const first = desk.generate(request)
  desk.generate(request)
  expect(desk.imageCount).toBe(2)
  desk.stopImages()
  expect(desk.active).toBe(0)
  expect(desk.imageCount).toBe(0)
  expect(new Desk({ ...deps, generateImage }).get(first.id).status).toBe('canceled')
  expect(generateImage).toHaveBeenCalledTimes(2)
})

test('앱에서 첨부한 이미지는 실제 형식을 확인해 50MB까지 보존하고 그 외 파일은 8MB만 허용한다', () => {
  const { desk, root } = setup()
  const size = 50 * 1024 ** 2
  const data = Buffer.alloc(size + 1)
  Buffer.from('89504e470d0a1a0a00000000', 'hex').copy(data)
  expect(() => desk.chat(DESKTOP, undefined, '초과', [], [{ name: 'a.png', bytes: data }])).toThrow('50MB')
  const within = data.subarray(0, size)
  const j = desk.chat(DESKTOP, undefined, '일반 대화', [], [{ name: 'a.png', bytes: within }])
  expect(j.files[0].size).toBe(size)
  expect(desk.files.bytes(j.id, j.files[0]).equals(within)).toBe(true)
  const path = join(root, '사진.png')
  writeFileSync(path, within)
  expect(desk.files.pick([path])[0].size).toBe(size)
  writeFileSync(path, Buffer.alloc(8 * 1024 ** 2 + 1))
  expect(() => desk.files.pick([path])).toThrow('8MB')
  expect(desk.jobs).toHaveLength(1)
})

test('종료된 수신처의 대기 작업과 파일은 원본만 유지하고 다른 연결로 전달하지 않는다', async () => {
  const { readFileSync } = await import('node:fs')
  const { root, desk, deps, manager, pass } = setup()
  const retired = Array.from({ length: 6 }, (_, i) => ({
    ...incomingRow, agent: '@dot', source: i ? 'app' : 'agent', id: crypto.randomUUID(),
    group: crypto.randomUUID(), created: 1, updated: 1, status: ['queued', 'running', 'waiting', 'done', 'queued', 'running'][i],
    updates: [], files: [], artifacts: [] as { id: string; name: string; size: number }[], answer: '이전 결과', error: '',
  }))
  const attachment = desk.files.put(retired[3].id, '이전.txt', Buffer.from('이전 결과'))
  retired[3].artifacts.push(attachment)
  const event = { id: crypto.randomUUID(), task_id: retired[1].id, kind: 'extra', text: '전달 금지' }
  const file = join(root, 'tasks.json')
  writeFileSync(file, JSON.stringify({ jobs: retired, events: [event] }))
  const current = new Desk(deps)
  expect(current.jobs).toHaveLength(0)
  expect(current.active).toBe(0)
  expect(current.desktopRunning).toBe(false)
  expect(() => current.get(retired[3].id)).toThrow()
  expect(() => current.dispatch(root, [{ ...incomingRow, agent: '@dot' }])).toThrow()
  expect(() => current.chat('@dot' as never, undefined, '금지', [])).toThrow()
  expect(() => current.chat(DESKTOP, retired[3].id, '이전 대화', [])).toThrow()
  expect(() => current.dispatch(root, [incomingRow], 'agent' as never)).toThrow()
  expect(() => current.dispatch(root, [incomingRow], 'desktop')).toThrow()
  expect(() => current.saveRoles([{ ...current.roles[0], agent: '@dot' }])).toThrow()
  const [fresh] = current.dispatch(root, [incomingRow])
  const seen = await current.poll(0, [event.id])
  expect(seen.new_tasks.map((t) => t.task_id)).toEqual([fresh.id])
  expect(seen.control_events).toEqual([])
  expect(manager.open).not.toHaveBeenCalled()
  current.report(fresh.id, 'reply', '완료')
  pass(31 * 86400000)
  current.sweep()
  expect(new Desk(deps).jobs).toEqual([])
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ jobs: retired, events: [event] })
  expect(current.files.bytes(retired[3].id, attachment).toString()).toBe('이전 결과')
})

test('저장에 실패한 삭제는 작업, 첨부와 대기 이벤트를 잃지 않고 다시 시도할 수 있다', async () => {
  const { mkdirSync } = await import('node:fs')
  const { root,desk,deps } = setup()
  const [job] = desk.dispatch(root,[incomingRow])
  await desk.poll(0,[])
  const artifact = desk.upload(job.id,'결과.txt',Buffer.from('결과 내용'))
  await desk.control(job.id,'cancel')
  const tmp = join(root,'tasks.json.tmp')
  mkdirSync(tmp)
  expect(() => desk.remove(job.id)).toThrow()
  expect(desk.get(job.id)).toBe(job)
  expect(desk.files.bytes(job.id,artifact).toString()).toBe('결과 내용')
  expect(new Desk(deps).get(job.id).status).toBe('canceled')
  rmSync(tmp,{ recursive:true })
  expect((await desk.poll(0,[])).control_events.map(c => c.kind)).toEqual(['cancel'])
  desk.remove(job.id)
  expect(new Desk(deps).jobs).toEqual([])
  expect(() => desk.files.bytes(job.id,artifact)).toThrow()
  expect((await desk.poll(0,[])).control_events).toEqual([])
})
