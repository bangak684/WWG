import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test, vi } from 'vitest'
import type { GitInfo } from '../shared/types'
import { AGENT_PRESETS, createSessionIndex, type AgentDef } from './agents'
import type { Reviewer } from './approval'
import type { AskResult } from './permissions'
import { SessionManager, type Sdk } from './sessions'
import { runSubagent, subagentTool, type Ask } from './subagent'

const FAKE_AGY = fileURLToPath(new URL('./fixtures/fake-agy.mjs', import.meta.url))
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

type Setup = { command?: string; auth?: 'missing'; verdict?: 'allow' | 'ask'; answer?: 'allow' | 'deny' }

async function delegate({ command, auth, verdict = 'allow', answer = 'allow' }: Setup = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'wwg-sub-'))
  dirs.push(dir)
  const def: AgentDef = { ...(AGENT_PRESETS.find((a) => a.id === 'antigravity') as AgentDef), command: process.execPath, args: [FAKE_AGY] }
  const reviewed: string[] = []
  const review: Reviewer = async (req) => {
    reviewed.push(req)
    return { decision: verdict, reason: verdict === 'allow' ? '프로젝트 의존성 설치' : '전역 설치' }
  }
  const asked: Array<{ name: string; input: Record<string, unknown> }> = []
  const ask: Ask = async (name, input) => {
    asked.push({ name, input })
    return (answer === 'allow' ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: '거절' }) as AskResult
  }
  const env = Object.fromEntries(Object.entries({ ...process.env, ...(command ? { FAKE_AGY_COMMAND: command } : {}), ...(auth ? { FAKE_AGY_AUTH: auth } : {}) }).filter((e): e is [string, string] => e[1] !== undefined))
  const index = createSessionIndex(join(dir, 'agent-sessions.json'))
  const t = subagentTool({ def, index, cwd: dir, env, review, ask })
  const result = await t.handler({ task: '테스트를 돌려줘' }, {})
  const text = result.content.map((c) => (c.type === 'text' ? c.text : '')).join('')
  return { result, text, asked, reviewed, index, dir }
}

test('하위 에이전트: 읽기·검사 명령은 규칙으로 자동 허용하고 답과 기록을 돌려준다', async () => {
  const { result, text, asked, reviewed, index, dir } = await delegate()
  expect(result.isError).toBeUndefined()
  expect(asked).toEqual([])
  expect(reviewed).toEqual([])
  expect(text).toContain('실행하겠습니다.')
  expect(text).toContain('[WWG] Antigravity 세션 agy-1 · 자동 허용 1건, AI 검토 후 허용 0건, 사용자 확인 0건')
  expect(text).toContain('- npm test: 자동 허용: 읽기·검사 명령')
  // WWG 세션 목록에 남아 나중에 열어 볼 수 있다
  expect(index.list('antigravity', dir)).toMatchObject([{ sessionId: 'agy-1', title: '테스트를 돌려줘' }])
})

test('하위 에이전트: 규칙에 없는 명령은 AI가 검토해 허용한다', async () => {
  const { text, asked, reviewed } = await delegate({ command: 'npm install lodash' })
  expect(asked).toEqual([])
  expect(reviewed).toHaveLength(1)
  expect(text).toContain('AI 검토 후 허용 1건')
  expect(text).toContain('- npm install lodash: AI 검토 후 허용: 프로젝트 의존성 설치')
})

test('하위 에이전트: AI가 문제 있다고 보면 부른 세션의 카드로 이유와 함께 묻는다', async () => {
  const { text, asked } = await delegate({ command: 'npm install -g something', verdict: 'ask', answer: 'deny' })
  expect(asked).toEqual([{ name: 'Antigravity · Bash', input: { command: 'npm install -g something', 'WWG 검토': 'AI 검토: 전역 설치' } }])
  expect(text).toContain('사용자 확인 1건')
  expect(text).toContain('- Antigravity · Bash: 사용자가 거절')
})

test('하위 에이전트: 물어볼 기준(git push)은 AI 검토 없이 바로 묻는다', async () => {
  const { asked, reviewed } = await delegate({ command: 'git push origin main' })
  expect(reviewed).toEqual([])
  expect(asked).toEqual([{ name: 'Antigravity · Bash', input: { command: 'git push origin main', 'WWG 검토': '물어볼 기준: git push' } }])
})

test('하위 에이전트: 로그인이 안 되어 있으면 오류로 돌려준다', async () => {
  const { result, text } = await delegate({ auth: 'missing' })
  expect(result.isError).toBe(true)
  expect(text).toContain('로그인이 필요합니다 (Authentication required)')
})

test('세션 관리: Claude 세션에만 하위 에이전트 도구를 붙이고, 그 요청은 이 세션의 권한 카드가 된다', async () => {
  const NO_GIT: GitInfo = { isRepo: false, branch: null, changes: [] }
  const optionsSeen: Array<Record<string, unknown>> = []
  const fakeRun = () => {
    let stop = () => {}
    const closed = new Promise<void>((r) => (stop = r))
    return {
      interrupt: vi.fn(),
      setModel: vi.fn(),
      setPermissionMode: vi.fn(),
      supportedModels: vi.fn(async () => []),
      getContextUsage: vi.fn(async () => ({ percentage: 0 })),
      close: vi.fn(() => stop()),
      async *[Symbol.asyncIterator]() {
        await closed
      },
    }
  }
  const sdk = (): Sdk => ({
    query: (p) => {
      optionsSeen.push(p.options as never)
      return fakeRun() as never
    },
    listSessions: async () => [],
    getSessionMessages: async () => [],
  })
  let ask: ((n: string, i: Record<string, unknown>, o: { signal: AbortSignal; toolUseID: string }) => Promise<AskResult>) | null = null
  const hook = vi.fn((ctx: { dir: string; env: Record<string, string>; ask: NonNullable<typeof ask> }) => {
    ask = ctx.ask
    return { antigravity: { type: 'stdio' as const, command: 'x' } }
  })
  const manager = new SessionManager({ sdk: sdk(), agents: { antigravity: sdk() }, env: { PATH: '/bin' }, emit: () => {}, readGit: async () => NO_GIT, subagents: hook })
  const view = await manager.open('/tmp/w', null)
  await manager.send(view.key, '안녕')
  expect(hook).toHaveBeenCalledTimes(1)
  expect(hook.mock.calls[0][0]).toMatchObject({ dir: '/tmp/w', env: { PATH: '/bin' } })
  expect(optionsSeen[0].mcpServers).toEqual({ antigravity: { type: 'stdio', command: 'x' } })
  // 하위 에이전트가 물으면 부른 세션에 권한 카드가 뜨고, 답하면 풀린다
  const answer = ask!('Antigravity · Bash', { command: 'git push' }, { signal: new AbortController().signal, toolUseID: 'antigravity:1' })
  await vi.waitFor(() => expect(view.pending).toMatchObject([{ id: 'antigravity:1', kind: 'permission', toolName: 'Antigravity · Bash' }]))
  expect(view.state).toBe('requires_action')
  manager.answer(view.key, 'antigravity:1', { kind: 'allow' })
  expect(await answer).toEqual({ behavior: 'allow', updatedInput: { command: 'git push' } })

  const other = await manager.open('/tmp/w', null, 'antigravity')
  await manager.send(other.key, '안녕')
  expect(hook).toHaveBeenCalledTimes(1)
  expect(optionsSeen[1].mcpServers).toBeUndefined()
  await manager.closeAll()
})

test('하위 에이전트: 답을 받으면 그 세션의 프로세스를 닫는다', async () => {
  const close = vi.fn()
  const sdk = { query: () => ({ close, async *[Symbol.asyncIterator]() { yield { type: 'system', subtype: 'init', session_id: 'x1' }; yield { type: 'assistant', message: { content: [{ type: 'text', text: '끝' }] } }; yield { type: 'result' } } }) }
  const result = await runSubagent({ sdk: sdk as unknown as Sdk, task: '해줘', cwd: '/', env: {}, ask: async () => ({ behavior: 'deny', message: '' }) as AskResult, name: '하위' })
  expect(result).toEqual({ text: '끝', sessionId: 'x1', error: null })
  expect(close).toHaveBeenCalled()
})
