import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { DESKTOP, DOT, type JobInput } from '../shared/desk'
import type { SessionView } from '../shared/types'
import { Desk } from './desk'
import { DotBridge } from './dot-bridge'

const roots: string[] = []
afterEach(() => { for (const p of roots.splice(0)) rmSync(p, { recursive: true, force: true }) })
const dot: JobInput = { agent: DOT, prompt: '보고서 작성', model: 'auto', effort: 'high', environment: 'web', files: [], worktree: false }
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
  expect(() => desk.dispatch(root, [dot, { ...dot, agent: 'bad' }])).toThrow()
  expect(() => desk.dispatch('/other', [dot])).toThrow()
  expect(() => desk.dispatch(root, [{ ...dot, prompt: '  ' }])).toThrow()
  expect(desk.jobs).toHaveLength(0)
  const jobs = desk.dispatch(root, Array(6).fill(dot))
  expect(desk.active).toBe(6)
  expect(() => desk.dispatch(root, [dot])).toThrow()
  const results = await Promise.all([desk.poll(0, []), desk.poll(0, [])])
  expect(results.map((v) => v.new_tasks.length)).toEqual([6, 0])
  expect(JSON.stringify(results)).not.toContain(root)
  expect(new Set(jobs.map((j) => j.id)).size).toBe(6)
  expect(() => desk.remove(jobs[0].id)).toThrow()
})

test('질문 대기만 남으면 잠자기 허용, 답변과 추가 지시는 확인될 때까지 다시 읽는다', async () => {
  const { root, desk, pass, deps } = setup()
  const [a, b] = desk.dispatch(root, [dot, dot])
  await desk.poll(0, [])
  desk.report(a.id, 'question', '언어는?')
  expect(desk.dotRunning).toBe(true)
  await desk.control(b.id, 'cancel')
  expect(desk.dotRunning).toBe(false)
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
  const [a] = desk.dispatch(root, [dot])
  expect((await incoming).new_tasks[0].task_id).toEqual(a.id)
  const [b] = desk.dispatch(root, [dot])
  pass(600010)
  desk.sweep()
  expect([a.status, b.status]).toEqual(['stale', 'queued'])
})

test('같은 CLI도 서로 다른 실행으로 두고 추가 지시, 취소와 결과를 분리한다', async () => {
  const { root, desk, views, manager } = setup()
  const local = { ...dot, agent: 'acp', model: 'custom', worktree: true }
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
  expect(() => desk.dispatch(root, [{ ...dot, files: [path] }])).toThrow()
  const [j] = desk.dispatch(root, [{ ...dot, files: [file.id] }])
  await desk.poll(0, [])
  writeFileSync(path, '바뀜')
  expect(desk.files.bytes(j.id, j.files[0]).toString()).toBe('요청')
  const artifact = desk.upload(j.id, '../../요청.txt', Buffer.from('결과'))
  expect(artifact.name).toEqual('요청.txt')
  expect(desk.files.bytes(j.id, artifact).toString()).toBe('결과')
  expect(() => desk.dot(j.id, true)).toThrow()
})

test('MCP 두 주소는 역할을 분리하며 외부 Origin, 임의 경로 및 종료된 연결을 거부한다', async () => {
  const { root, desk } = setup()
  const bridge = new DotBridge(desk, vi.fn())
  await bridge.enable()
  const { url, agentUrl } = bridge.snapshot()
  const rpc = (target: string, method: string, params: unknown = {}, origin?: string) => fetch(target, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(origin ? { Origin: origin } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const tool = async (target: string, name: string, args: Record<string, unknown>) => {
    const response = await rpc(target, 'tools/call', { name, arguments: args })
    const r = await response.json() as any
    if (r.error || r.result.isError) throw new Error('도구 요청 거절')
    return JSON.parse(r.result.content[0].text)
  }
  try {
    expect((await rpc(url, 'tools/list', {}, 'https://example.org')).status).toBe(404)
    expect((await rpc(url + 'x', 'tools/list')).status).toBe(404)
    const r = await rpc(url, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'wwg-test', version: '1' } })
    expect((await r.json() as any).result.serverInfo.name).toBe('wwg-dot')
    await expect(tool(url, 'dispatch_tasks', { tasks: [{prompt: 'bad'}] })).rejects.toThrow()
    const [app] = desk.dispatch(root, [dot])
    await expect(tool(agentUrl, 'get_task_status', { task_id: app.id })).rejects.toThrow()
    const batch = await tool(agentUrl, 'dispatch_tasks', { tasks: [{ prompt: 'agent test', attachments: [{ name: 'a.txt', base64: 'YQ==' }] }] })
    const task_id = batch.task_ids[0]
    const tasks = (await tool(url, 'poll_tasks', { wait_seconds: 0 })).new_tasks
    expect(tasks).toHaveLength(2)
    const file_id = tasks.find((t: any) => t.task_id === task_id).attached_files[0].id
    expect((await tool(url, 'download_attached_file', { task_id, file_id })).base64).toBe('YQ==')
    await tool(url, 'ask_followup', { task_id, question: '확인?' })
    await tool(agentUrl, 'answer_followup', { task_id, text: '네' })
    const out = await tool(url, 'upload_artifact', { task_id, name: 'out.txt', base64: 'Yg==' })
    await tool(url, 'reply_to_app', { task_id, answer: '완료' })
    expect((await tool(agentUrl, 'download_artifact', { task_id, file_id: out.id })).base64).toBe('Yg==')
    expect((await tool(agentUrl, 'get_batch_status', { batch_id: batch.batch_id }))[0].answer).toBe('완료')
  } finally { bridge.stop() }
  await expect(rpc(url, 'tools/list')).rejects.toThrow()
})

test('저장한 역할은 같은 CLI에서도 별도 지침으로 위임하고 이전 기록에 영향을 주지 않는다', async () => {
  const { desk, deps, root, manager } = setup()
  const [plan, build] = desk.roles
  desk.saveRoles([plan, build])
  const board = new Desk(deps)
  const batch = board.dispatch(root, [plan, build].map((r) => ({ ...dot, role: r.id, agent: r.agent, model: '', effort: '' })))
  board.saveRoles([])
  await vi.waitFor(() => expect(manager.send).toHaveBeenCalledTimes(2))
  for (const [i, role] of [plan, build].entries()) {
    expect(manager.open).toHaveBeenCalledWith(root, null, 'acp', { worktree: false, delegated: true })
    expect(manager.send).toHaveBeenCalledWith('k' + i, expect.stringContaining(role.instructions))
    expect(batch[i].roleName).toBe(role.name)
  }
  expect(() => board.saveRoles([plan, plan])).toThrow()
  expect(() => board.saveRoles([{ ...plan, model: 'anthropic/claude' }])).toThrow()
  expect(() => board.dispatch(root, [{ ...dot, role: 'plan' }])).toThrow()
})

test('Dot과 ChatGPT 앱의 대화, 제어, 첨부, 후속 문맥은 서로 섞이지 않는다', async () => {
  const { desk, deps } = setup()
  const a = desk.chat(DOT, undefined, '질문 A', [])
  const b = desk.chat(DESKTOP, undefined, '질문 B', [])
  expect(() => desk.chat(DOT, a.thread, '중복', [])).toThrow()
  const dotJobs = await desk.poll(0, [])
  expect(dotJobs.new_tasks.map((t) => t.prompt)).toEqual(['질문 A'])
  expect(() => desk.report(b.id, 'reply', '도용')).toThrow()
  expect((await desk.poll(0, [], undefined, DESKTOP)).new_tasks.map((t) => t.prompt)).toEqual(['질문 B'])
  await desk.control(b.id, 'extra', '추가')
  desk.report(a.id, 'question', '확인?')
  await desk.control(a.id, 'answer', '네')
  const events = (await desk.poll(0, [])).control_events
  expect(events.map((e) => e.text)).toEqual(['네'])
  const desktopEvents = (await desk.poll(0, events.map((e) => e.id), undefined, DESKTOP)).control_events
  expect(desktopEvents.map((e) => e.text)).toEqual(['추가'])
  expect((await desk.poll(0, [])).control_events).toEqual(events)
  expect(() => desk.upload(b.id, 'bad', Buffer.from('bad'))).toThrow()
  desk.report(a.id, 'reply', '답변 A')
  const reload = new Desk(deps)
  expect(() => reload.chat(DESKTOP, a.thread, '섞기', [])).toThrow()
  reload.chat(DOT, a.thread, '후속', [])
  const next = (await reload.poll(0, [])).new_tasks[0]
  expect(next.conversation_id).toEqual(a.thread)
  expect(next.recent_messages?.map((m) => m.text)).toEqual(['질문 A','확인?','네','답변 A'])
})

test('데스크톱 STDIO에서 위임 승인, 결과, Dot과의 격리, 재접속, 해제까지 검증한다', async () => {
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
    const secret = desk.chat(DOT, undefined, '다른 수신자', [])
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

test('터널의 새 MCP 요청은 id 0을 유지하고 Dot 전용 도구로만 작업을 주고받는다', async () => {
  const { root, desk } = setup()
  const bridge = new DotBridge(desk, vi.fn())
  await bridge.enable()
  const { url } = bridge.snapshot()
  const rpc = async (method: string, name?: string, args = {}, version = '2026-07-28') => {
    const _meta = {
      'io.modelcontextprotocol/protocolVersion': version,
      'io.modelcontextprotocol/clientCapabilities': {},
      'io.modelcontextprotocol/clientInfo': { name: 'wwg-test', version: '1' },
    }
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
        'Mcp-Protocol-Version': version, 'Mcp-Method': method, ...(name ? { 'Mcp-Name': name } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 0, method, params: { _meta, ...(name ? { name, arguments: args } : {}) } }),
    })
    const message = await response.json() as any
    expect(message).toMatchObject({ jsonrpc: '2.0', id: 0 })
    return { status: response.status, ...message }
  }
  try {
    const [job] = desk.dispatch(root, [dot])
    expect(await rpc('server/discover')).toMatchObject({ status: 200, result: { _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'wwg-dot' } } } })
    const list = await rpc('tools/list')
    expect(list.result.tools.map((t: { name: string }) => t.name).sort()).toEqual([
      'ask_followup', 'cancel_request', 'download_attached_file', 'get_current_user', 'get_task', 'poll_tasks', 'reply_to_app', 'report_progress', 'send_to_app', 'upload_artifact',
    ])
    const check = await rpc('tools/call', 'get_current_user')
    expect(JSON.parse(check.result.content[0].text)).toEqual({ connected: true, name: 'WWG' })
    const missing = await rpc('tools/call', 'wwg_status')
    expect(missing.error || missing.result.isError).toBeTruthy()
    const unsupported = await rpc('tools/call', 'poll_tasks', { wait_seconds: 0 }, '2099-01-01')
    expect(unsupported.error.code).toBe(-32022)
    expect(desk.lastPoll).toBe(0)
    const poll = await rpc('tools/call', 'poll_tasks', { wait_seconds: 0 })
    expect(JSON.parse(poll.result.content[0].text).new_tasks).toMatchObject([{ task_id: job.id }])
    await rpc('tools/call', 'reply_to_app', { task_id: job.id, answer: '확인' })
    expect(desk.get(job.id).answer).toBe('확인')
    const invalid = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' })
    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32700 } })
  } finally { bridge.stop() }
})

test('Dot이 로컬 폴더나 CLI 없이 역할 지침을 받아 한 묶음을 관리한다', async () => {
  const { desk, manager } = setup()
  const jobs = desk.dispatch('', desk.roles.map((r) => ({ ...dot, role: r.id })))
  const { new_tasks } = await desk.poll(0, [])
  expect(new_tasks.map((j) => j.role)).toEqual(desk.roles.map((r) => r.name))
  expect(new_tasks.every((j, i) => j.batch_id === jobs[0].group && j.role_instructions === desk.roles[i].instructions && !('dir' in j))).toBe(true)
  expect(manager.open).not.toHaveBeenCalled()
  expect(() => desk.dispatch('', [{ ...dot, agent: 'acp' }])).toThrow()
})

test('메인 에이전트의 위임 권한은 세션과 요청별로 분리하고 재개해도 같은 작업만 이어 본다', async () => {
  const { desk, root } = setup()
  const bridge = new DotBridge(desk, vi.fn())
  const a = await bridge.link('codex', root)
  const b = await bridge.link('codex', root)
  const tool = async (url: string, name: string, args: Record<string, unknown> = {}) => {
    const response = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    })
    const rpc = await response.json() as any
    if (rpc.error || rpc.result.isError) throw new Error('거절')
    return JSON.parse(rpc.result.content[0].text)
  }
  try {
    expect(() => a.begin('first')).toThrow()
    await bridge.enable()
    const { url, agentUrl } = bridge.snapshot()
    await expect(tool(a.url, 'read_push_messages')).rejects.toThrow()
    a.begin('first')
    b.begin('second')
    const tasks = Array.from({ length: 6 }, (_, i) => ({ role_name: '역할' + i, prompt: '작업' + i }))
    const { batch_id, task_ids } = await tool(a.url, 'dispatch_tasks', { tasks })
    const task_id = task_ids[0]
    for (const target of [b.url, agentUrl]) {
      expect(await tool(target, 'get_batch_status', { batch_id })).toEqual([])
      await expect(tool(target, 'get_task_status', { task_id })).rejects.toThrow()
      await expect(tool(target, 'cancel_task', { task_id })).rejects.toThrow()
    }
    expect((await tool(url, 'poll_tasks', { wait_seconds: 0 })).new_tasks).toHaveLength(6)
    const received = await tool(url, 'get_task', { task_id })
    expect(received).toMatchObject({ batch_id, role: '역할0', prompt: '작업0' })
    expect(received).not.toHaveProperty('owner')
    await tool(url, 'send_to_app', { task_id, message: '시작' })
    const waiting = vi.spyOn(desk, 'waitForJobs')
    const pending = tool(a.url, 'get_batch_status', { batch_id, wait_seconds: 20 })
    await vi.waitFor(() => expect(waiting).toHaveBeenCalled())
    await tool(url, 'ask_followup', { task_id, question: '질문' })
    expect((await pending)[0].status).toBe('waiting')
    await tool(a.url, 'answer_followup', { task_id, text: '답변' })
    expect((await tool(url, 'poll_tasks', { wait_seconds: 0 })).control_events[0].text).toBe('답변')
    await tool(url, 'reply_to_app', { task_id, answer: '결과' })
    await tool(url, 'cancel_request', { task_id: task_ids[1], reason: '취소' })
    expect(desk.get(task_ids[1]).status).toBe('canceled')
    a.end()
    await expect(tool(a.url, 'read_push_messages')).rejects.toThrow()
    b.begin('first')
    expect((await tool(b.url, 'get_task_status', { task_id })).answer).toBe('결과')
    bridge.stop()
    await bridge.enable()
    await expect(tool(b.url, 'read_push_messages')).rejects.toThrow()
  } finally { a.close(); b.close(); bridge.stop() }
})

test('기존 묶음에서 선택한 작업만 새 대화의 배경으로 이어 간다', async () => {
  const { desk, deps } = setup()
  const [a, b] = desk.dispatch('', [dot, { ...dot, prompt: '다른 역할' }])
  await desk.poll(0, [])
  expect(() => desk.chat(DOT, a.id, '아직 실행 중', [])).toThrow()
  desk.report(a.id, 'reply', '첫 결과')
  desk.report(b.id, 'reply', '다른 결과')
  const loaded = new Desk(deps)
  expect(() => loaded.chat(DESKTOP, a.id, '다른 수신자', [])).toThrow()
  const follow = loaded.chat(DOT, a.id, '검토', [], [{name: '사진.png', bytes: new Uint8Array([1, 2])}])
  expect(follow.thread).toBe(a.id)
  expect(follow.files[0].size).toBe(2)
  const next = (await loaded.poll(0, [])).new_tasks[0]
  expect(next.recent_messages?.map((m) => m.text)).toEqual([dot.prompt, '첫 결과'])
  loaded.report(follow.id, 'reply', '두 번째 답변')
  loaded.chat(DOT, a.id, '재검토', [])
  expect((await loaded.poll(0, [])).new_tasks[0].recent_messages?.map((m) => m.text))
    .toEqual([dot.prompt, '첫 결과', '검토', '두 번째 답변'])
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
  expect(() => desk.dispatch(deps.root, [{ ...dot, agent: '@image' }])).toThrow()
  await vi.waitFor(() => expect(first.status).toBe('done'))
  expect(desk.imageCount).toBe(0)
  expect(first.artifacts).toHaveLength(1)
  expect(desk.files.bytes(first.id, first.artifacts[0])).toEqual(image)
  expect(desk.files.bytes(first.id, first.files[0])).toEqual(image)
  for (const who of [DOT, DESKTOP] as const) {
    expect((await desk.poll(0, [], undefined, who)).new_tasks).toHaveLength(0)
    expect(() => desk.inbox(first.id, who)).toThrow()
  }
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
  expect(() => desk.chat(DOT, undefined, '초과', [], [{ name: 'a.png', bytes: data }])).toThrow('50MB')
  const within = data.subarray(0, size)
  const j = desk.chat(DOT, undefined, '일반 대화', [], [{ name: 'a.png', bytes: within }])
  expect(j.files[0].size).toBe(size)
  expect(desk.files.bytes(j.id, j.files[0]).equals(within)).toBe(true)
  const path = join(root, '사진.png')
  writeFileSync(path, within)
  expect(desk.files.pick([path])[0].size).toBe(size)
  writeFileSync(path, Buffer.alloc(8 * 1024 ** 2 + 1))
  expect(() => desk.files.pick([path])).toThrow('8MB')
  expect(desk.jobs).toHaveLength(1)
})
