import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { AGENT_PRESETS, createSessionIndex, loadAgents } from './agents'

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

test('파일의 에이전트를 더하고, 같은 id는 파일이 이기고, 틀린 항목과 claude는 버린다', () => {
  const file = join(temp(), 'agents.json')
  writeFileSync(file, JSON.stringify({ agents: [
    { id: 'goose', name: 'Goose', command: 'goose', args: ['acp'] },
    { id: 'omp', name: 'Oh My Pi 개발판', command: '/opt/omp', args: ['--mode', 'acp'] },
    { id: 'claude', name: '가짜', command: 'x', args: [] },
    { id: '대문자 X', name: 'x', command: 'x', args: [] },
    { id: 'noargs', name: 'x', command: 'x' },
  ] }))
  const agents = loadAgents(file)
  expect(agents.map((a) => a.id)).toEqual(['codex', 'muse', 'hermes', 'antigravity', 'opencode', 'deepseek', 'copilot', 'pi', 'goose', 'omp'])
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
