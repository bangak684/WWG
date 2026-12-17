import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test } from 'vitest'
import { AUTH_REQUIRED, acpSdk, errorText } from './acp'
import { AGENT_PRESETS, createSessionIndex, loadAgents, type AgentDef } from './agents'
import { createQueue } from './queue'

// Antigravity CLI(`agy acp`) 연결. 진짜 agy 대신 문서의 동작을 흉내 내는 가짜를 자식 프로세스로 띄운다
const FAKE_AGY = fileURLToPath(new URL('./fixtures/fake-agy.mjs', import.meta.url))
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'wwg-agy-'))
  dirs.push(d)
  return d
}

const antigravity = () => AGENT_PRESETS.find((a) => a.id === 'antigravity') as AgentDef

test('기본 목록에 Antigravity가 agy acp 명령으로 들어 있다', () => {
  expect(antigravity()).toEqual({ id: 'antigravity', name: 'Antigravity', command: 'agy', args: ['acp'], login: 'agy acp --login', approval: 'auto', subagent: true })
  const dir = tempDir()
  expect(loadAgents(join(dir, '없는 파일.json')).map((a) => a.id)).toContain('antigravity')
})

test('agents.json으로 Antigravity 명령을 고치고 자동 허용·하위 에이전트를 끌 수 있다', () => {
  const dir = tempDir()
  const file = join(dir, 'agents.json')
  writeFileSync(file, JSON.stringify({ agents: [
    { id: 'antigravity', name: 'Antigravity', command: '/opt/homebrew/bin/agy', args: ['acp', '--sandbox'], approval: 'ask', subagent: false },
    { id: 'bad', name: '틀린 값', command: 'x', args: [], approval: 'always' },
  ] }))
  const list = loadAgents(file)
  expect(list.filter((a) => a.id === 'antigravity')).toEqual([{ id: 'antigravity', name: 'Antigravity', command: '/opt/homebrew/bin/agy', args: ['acp', '--sandbox'], approval: 'ask', subagent: false }])
  expect(list.some((a) => a.id === 'bad')).toBe(false)
})

test('ACP 오류 -32000은 로그인이 필요하다고 알린다', () => {
  expect(errorText({ code: AUTH_REQUIRED, message: 'Authentication required' })).toBe('로그인이 필요합니다 (Authentication required)')
  expect(errorText({ code: -32002, message: 'Session not found: x' })).toBe('Session not found: x')
  expect(errorText({})).toBe('에이전트 오류')
})

type Drive = { resume?: string; env?: Record<string, string>; allow?: boolean; send?: string; approval?: 'ask' | 'auto' }

// acpSdk를 세션 관리처럼 돌린다. 결과가 오면 입력을 닫는다. 오류는 결과 메시지로 오거나 끝에 던져진다
async function drive({ resume, env = {}, allow = true, send, approval = 'ask' }: Drive) {
  const dir = tempDir()
  const index = createSessionIndex(join(dir, 'agent-sessions.json'))
  const def: AgentDef = { ...antigravity(), command: process.execPath, args: [FAKE_AGY], approval }
  const prompt = createQueue<SDKUserMessage>()
  const asked: Array<{ name: string; input: unknown }> = []
  const run = acpSdk(def, index).query({
    prompt: prompt.iterable,
    options: {
      cwd: dir,
      resume,
      env: { ...process.env, ...env },
      canUseTool: async (name: string, input: Record<string, unknown>) => {
        asked.push({ name, input })
        return allow ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: '거절' }
      },
    } as never,
  })
  const messages: SDKMessage[] = []
  const errors: string[] = []
  try {
    for await (const m of run) {
      messages.push(m)
      const raw = m as unknown as { type: string; subtype?: string; errors?: string[] }
      if (raw.type === 'system' && raw.subtype === 'init') {
        if (send) prompt.push({ type: 'user', message: { role: 'user', content: send }, parent_tool_use_id: null } as SDKUserMessage)
        else prompt.end()
      }
      if (raw.type === 'result') {
        errors.push(...(raw.errors ?? []))
        prompt.end()
      }
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err))
  } finally {
    run.close()
  }
  return { messages, errors, asked, index, dir }
}

// 화면에 그려질 글·도구 줄만 뽑는다
function lines(messages: SDKMessage[]): string[] {
  const out: string[] = []
  for (const m of messages as unknown as Array<{ type: string; message?: { content: unknown } }>) {
    if (m.type !== 'user' && m.type !== 'assistant') continue
    const content = m.message?.content
    if (typeof content === 'string') out.push(`${m.type}: ${content}`)
    else if (Array.isArray(content))
      for (const c of content as Array<Record<string, unknown>>) {
        if (c.type === 'text') out.push(`${m.type}: ${c.text}`)
        if (c.type === 'tool_use') out.push(`${c.name}(${JSON.stringify(c.input)})`)
        if (c.type === 'tool_result') out.push(`결과: ${c.content}${c.is_error ? ' [오류]' : ''}`)
      }
  }
  return out
}

test('새 세션에서 대화하고, 명령 허용은 Allow(이번 한 번)를 고르고, 목록에 남는다', async () => {
  const { messages, errors, asked, index, dir } = await drive({ send: '테스트 돌려줘' })
  expect(errors).toEqual([])
  expect(asked).toEqual([{ name: 'Bash', input: { command: 'npm test' } }])
  // 생각·명령 목록 같은 모르는 알림은 건너뛴다
  expect(lines(messages)).toEqual(['assistant: 실행하겠습니다.', 'Bash({"command":"npm test"})', '결과: 고름: allow'])
  expect(index.list('antigravity', dir)).toMatchObject([{ sessionId: 'agy-1', title: '테스트 돌려줘' }])
})

test('거절하면 Deny를 고른다', async () => {
  const { messages } = await drive({ send: '테스트 돌려줘', allow: false })
  expect(lines(messages)).toContain('결과: 고름: deny [오류]')
})

test('지난 세션은 session/load로 지난 대화를 다시 받는다', async () => {
  const { messages, errors } = await drive({ resume: 'agy-old' })
  expect(errors).toEqual([])
  expect(lines(messages)).toEqual(['user: 지난 질문', 'assistant: 지난 답'])
})

test('로그인이 안 되어 있으면 로그인하라고 알린다', async () => {
  const { errors } = await drive({ env: { FAKE_AGY_AUTH: 'missing' } })
  expect(errors).toHaveLength(1)
  expect(errors[0]).toContain('로그인이 필요합니다 (Authentication required)')
  expect(errors[0]).toContain('터미널에서')
})

test('자동 허용: 읽기·검사 명령은 묻지 않고 이번 한 번 허용하고, 대화에 [자동 허용]으로 보인다', async () => {
  const { messages, errors, asked } = await drive({ send: '테스트 돌려줘', approval: 'auto' })
  expect(errors).toEqual([])
  expect(asked).toEqual([])
  expect(lines(messages)).toContain('결과: [자동 허용: 읽기·검사 명령]\n고름: allow')
})

test('자동 허용이어도 물어볼 기준(git push)은 이유를 붙여 묻는다', async () => {
  const { messages, asked } = await drive({ send: '올려줘', approval: 'auto', env: { FAKE_AGY_COMMAND: 'git push origin main' } })
  expect(asked).toEqual([{ name: 'Bash', input: { command: 'git push origin main', 'WWG 검토': '물어볼 기준: git push' } }])
  expect(lines(messages)).toContain('결과: 고름: allow')
})
