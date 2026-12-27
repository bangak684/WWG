import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { AGENT_PRESETS, createAgentStore, createSessionIndex, loadAgents } from './agents'

const dirs: string[] = []
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'wwg-agents-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

test('파일이 없거나 틀리면 기본 목록만 쓴다', () => {
  const dir = temp()
  expect(loadAgents(join(dir, 'agents.json'))).toEqual(AGENT_PRESETS)
  writeFileSync(join(dir, 'agents.json'), '{틀린 JSON')
  expect(loadAgents(join(dir, 'agents.json'))).toEqual(AGENT_PRESETS)
})

test('파일의 에이전트를 더하고, 같은 id는 파일이 이기고, 틀린 항목은 버린다', () => {
  const file = join(temp(), 'agents.json')
  writeFileSync(file, JSON.stringify({ agents: [
    { id: 'goose', name: 'Goose', command: 'goose', args: ['acp'] },
    { id: 'omp', name: 'Oh My Pi 개발판', command: '/opt/omp', args: ['--mode', 'acp'] },
    { id: '대문자 X', name: 'x', command: 'x', args: [] },
    { id: 'noargs', name: 'x', command: 'x' },
  ] }))
  const agents = loadAgents(file)
  expect(agents.map((a) => a.id)).toEqual(['claude', 'codex', 'muse', 'hermes', 'antigravity', 'opencode', 'deepseek', 'copilot', 'pi', 'goose', 'omp'])
  expect(agents.find((a) => a.id === 'omp')?.command).toBe('/opt/omp')
})

test('Codex 프리셋은 npx로 @agentclientprotocol/codex-acp 고정 버전을 실행한다', () => {
  expect(AGENT_PRESETS.find((a) => a.id === 'codex')).toMatchObject({
    command: 'npx',
    args: ['-y', '@agentclientprotocol/codex-acp@2.15.0'],
  })
})

test('DeepSeek Harness는 설치된 dsh acp를 쓰고 자동 승인을 켜지 않는다', () => {
  expect(AGENT_PRESETS.find((a) => a.id === 'deepseek')).toEqual({ id: 'deepseek', name: 'DeepSeek Harness', command: 'dsh', args: ['acp'] })
})

test('OpenCode가 기본 목록에 있다', () => {
  expect(AGENT_PRESETS.find((a) => a.id === 'opencode')).toEqual({ id: 'opencode', name: 'OpenCode', command: 'opencode', args: ['acp'], login: 'opencode auth login' })
})

test('세션 목록은 에이전트와 폴더로 나누고, 첫 제목을 지키고, 최근 것을 앞에 둔다', () => {
  const dir = temp()
  const file = join(dir, 'sub', 'agent-sessions.json')
  const index = createSessionIndex(file)
  index.touch({ agent: 'omp', sessionId: 'a', dir: '/p', title: '첫 질문', lastModified: 1 })
  index.touch({ agent: 'omp', sessionId: 'b', dir: '/p', title: '다른 세션', lastModified: 2 })
  index.touch({ agent: 'muse', sessionId: 'c', dir: '/p', title: 'muse', lastModified: 3 })
  index.touch({ agent: 'omp', sessionId: 'a', dir: '/p', title: '두 번째 질문', lastModified: 4 })
  expect(index.list('omp', '/p').map((s) => [s.sessionId, s.title, s.lastModified])).toEqual([['a', '첫 질문', 4], ['b', '다른 세션', 2]])
  expect(index.list('omp', '/q')).toEqual([])
  // 앱을 다시 켜도 남는다
  expect(createSessionIndex(file).list('muse', '/p')).toHaveLength(1)
  expect(JSON.parse(readFileSync(file, 'utf8')).sessions).toHaveLength(3)
})

test('색인의 세션 이름을 바꾸고 지운다', () => {
  const file = join(temp(), 'agent-sessions.json')
  const index = createSessionIndex(file)
  index.touch({ agent: 'omp', sessionId: 'a', dir: '/p', title: '첫 질문', lastModified: 1 })
  index.touch({ agent: 'omp', sessionId: 'b', dir: '/p', title: '다른 세션', lastModified: 2 })
  index.rename('omp', 'a', '새 이름')
  index.touch({ agent: 'omp', sessionId: 'a', dir: '/p', title: '또 다른 글', lastModified: 3 }) // 바꾼 이름을 지킨다
  expect(createSessionIndex(file).list('omp', '/p').map((s) => s.title)).toEqual(['새 이름', '다른 세션'])
  index.remove('omp', 'a')
  expect(createSessionIndex(file).list('omp', '/p').map((s) => s.sessionId)).toEqual(['b'])
  expect(() => index.rename('omp', 'none', 'x')).toThrow('모르는 세션입니다')
})

test('직접 연 세션과 위임한 세션을 구분하고 이어서 말하거나 이름을 바꿔도 위임 표시를 남긴다', () => {
  const file = join(temp(), 'agents-index.json')
  const index = createSessionIndex(file)
  const common = { agent: 'same', dir: '/p', title: '테스트', lastModified: 3 }
  index.touch({ ...common, sessionId: 'main' })
  index.touch({ ...common, sessionId: 'child', subagent: true })
  index.touch({ ...common, sessionId: 'child', lastModified: 4 })
  index.rename('same', 'child', '이름 변경')
  const restored = createSessionIndex(file).list('same', '/p')
  expect(restored.filter((s) => s.subagent).map((s) => s.sessionId)).toEqual(['child'])
})

test('세션을 다시 기록할 때 전용 Codex 사본과 하위 세션 표시를 모두 보존한다', () => {
  const file = join(temp(), 'sessions.json')
  const index = createSessionIndex(file)
  const row = { agent:'codex', dir:'/work', sessionId:'same', title:'첫 제목', lastModified:1 }
  index.touch({ ...row, subagent:true, codexLocal:true })
  index.touch({ ...row, title:'둘째 제목', lastModified:3 })
  expect(createSessionIndex(file).registered()).toEqual([{ ...row, subagent:true, codexLocal:true, lastModified:3 }])
})

test('세션 목록 저장을 마친 경우에만 메모리의 제목을 바꾼다', () => {
  const file = join(temp(), 'sessions.json')
  const index = createSessionIndex(file)
  const row = { agent:'codex', dir:'/work', sessionId:'session', title:'원래 제목', lastModified:1 }
  index.touch(row)
  rmSync(file)
  mkdirSync(file)
  expect(() => index.rename(row.agent, row.sessionId, '저장 실패')).toThrow()
  expect(index.registered()).toEqual([row])
})

test('읽을 수 없는 대화 색인을 빈 목록으로 덮지 않는다', () => {
  const file = join(temp(), 'sessions.json')
  const row = { agent:'codex', dir:'/work', sessionId:'session', title:'원래 제목', lastModified:1 }
  for (const text of ['{"sessions":[', '{"sessions":false}']) {
    writeFileSync(file, text)
    const index = createSessionIndex(file)
    expect(index.registered()).toEqual([])
    expect(() => index.touch(row)).toThrow('세션 목록')
    expect(readFileSync(file, 'utf8')).toBe(text)
    writeFileSync(file, JSON.stringify({sessions:[row]}))
    index.touch({ ...row, sessionId:'second' })
    expect(index.registered().map(r => r.sessionId)).toEqual(['second', 'session'])
  }
})

test('한 색인이 다른 색인의 새 대화나 사용자가 붙인 제목을 덮지 않는다', () => {
  const file = join(temp(),'sessions.json')
  const a = createSessionIndex(file), b = createSessionIndex(file)
  const row = { agent:'codex', dir:'/work', sessionId:'first', title:'원래', lastModified:1 }
  a.touch(row)
  b.rename('codex','first','바꾼 제목')
  a.touch({ ...row, sessionId:'second' })
  b.touch({ ...row, sessionId:'third' })
  expect(createSessionIndex(file).registered().map(r => [r.sessionId,r.title]))
    .toEqual([['third','원래'],['second','원래'],['first','바꾼 제목']])
  a.remove('codex','second')
  expect(createSessionIndex(file).registered().map(r => r.sessionId)).toEqual(['third','first'])
})

test('이미 읽은 세션 파일이 손상된 동안 유효했던 목록을 보여 주고 변경을 저장하지 않는다', () => {
  const file = join(temp(),'sessions.json')
  const index = createSessionIndex(file)
  const row = { agent:'deepseek', dir:'/work', sessionId:'one', title:'제목', lastModified:1 }
  index.touch(row)
  writeFileSync(file,'{"sessions":[')
  expect(() => index.touch({ ...row, sessionId:'two' })).toThrow('세션 목록')
  expect(readFileSync(file,'utf8')).toBe('{"sessions":[')
  expect(index.registered()).toEqual([row])
  writeFileSync(file, JSON.stringify({ sessions:[{ ...row,title:'복구' }] }))
  index.touch({ ...row, sessionId:'two' })
  expect(index.registered().map(r => r.title)).toEqual(['제목','복구'])
})

test('손상되거나 외부에서 바뀐 하네스 설정을 기본 설정으로 덮지 않는다', () => {
  const root = temp()
  const file = join(root,'agents.json')
  const store = () => createAgentStore(file, root, createSessionIndex(join(root,'sessions.json')))
  for (const raw of ['{"agents":[', '{"agents":null}']) {
    writeFileSync(file,raw)
    expect(() => store().setEnabled('deepseek',false)).toThrow('설정')
    expect(readFileSync(file,'utf8')).toBe(raw)
  }
  writeFileSync(file,'{"agents":[]}')
  const loaded = store()
  const updated = '{"agents":[],"enabled":{"codex":false}}'
  writeFileSync(file,updated)
  expect(() => loaded.setEnabled('deepseek',false)).toThrow('설정')
  expect(readFileSync(file,'utf8')).toBe(updated)
})

test('많은 협업을 수행해도 직접 만든 세션이 먼저 사라지지 않고 하위 목록도 제한된다', () => {
  const file = join(temp(),'sessions.json')
  const common = { agent:'codex',dir:'/test',title:'직접 연 대화',lastModified:100 }
  const rows = Array.from({ length:500 },(_,i) => ({ ...common,sessionId:'s'+i,subagent:true }))
  writeFileSync(file,JSON.stringify({ sessions:[...rows,{ ...common,sessionId:'main' }] }))
  createSessionIndex(file).touch({ ...common,subagent:true,sessionId:'new' })
  const restored = createSessionIndex(file).registered()
  expect(restored).toHaveLength(501)
  expect(restored.at(-1)?.sessionId).toBe('main')
  expect(restored[0].sessionId).toBe('new')
  expect(restored.some(s => s.sessionId === 's499')).toBe(false)
})
