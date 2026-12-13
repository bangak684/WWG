import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { createSdkMcpServer, tool, type McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { acpSdk } from './acp'
import type { AgentDef, SessionIndex } from './agents'
import { reviewGate, type Decision, type Gate, type Reviewer } from './approval'
import type { AskResult } from './permissions'
import { createQueue } from './queue'
import type { Sdk } from './sessions'

// Claude 세션이 ACP 에이전트(Antigravity)를 하위 에이전트로 부르는 도구.
// 하위 에이전트의 권한 요청은 reviewGate가 판단하고, 물어야 하면 부른 Claude 세션의 권한 카드로 묻는다.

export type Ask = (toolName: string, input: Record<string, unknown>, opts: { signal: AbortSignal; toolUseID: string }) => Promise<AskResult>
export type Logged = Decision & { tool: string }
export const DELEGATE_TOOL = 'delegate'

type RunOptions = { sdk: Sdk; task: string; cwd: string; env: Record<string, string>; ask: Ask; signal?: AbortSignal; name: string }

// 하위 에이전트 세션을 한 번 돌려 마지막 답을 모은다. 첫 결과가 오면 입력을 닫는다
export async function runSubagent({ sdk, task, cwd, env, ask, signal, name }: RunOptions): Promise<{ text: string; sessionId: string; error: string | null }> {
  const prompt = createQueue<SDKUserMessage>()
  let n = 0
  const run = sdk.query({
    prompt: prompt.iterable,
    options: {
      cwd,
      env,
      // 사용자에게 묻는 카드에는 어느 에이전트의 요청인지 붙인다
      canUseTool: (toolName: string, input: Record<string, unknown>, o: { signal: AbortSignal }) => ask(`${name} · ${toolName}`, input, { signal: o.signal, toolUseID: `${name}:${Date.now()}:${n++}` }),
    } as never,
  })
  const onAbort = () => run.close()
  signal?.addEventListener('abort', onAbort, { once: true })
  const texts: string[] = []
  let sessionId = ''
  let error: string | null = null
  try {
    for await (const m of run as AsyncIterable<SDKMessage>) {
      const raw = m as unknown as { type: string; subtype?: string; session_id?: string; is_error?: boolean; errors?: string[]; message?: { content: unknown } }
      if (raw.type === 'system' && raw.subtype === 'init') {
        sessionId = raw.session_id ?? ''
        prompt.push({ type: 'user', message: { role: 'user', content: task }, parent_tool_use_id: null } as SDKUserMessage)
      } else if (raw.type === 'assistant' && Array.isArray(raw.message?.content)) {
        for (const c of raw.message.content as Array<Record<string, unknown>>) if (c.type === 'text' && typeof c.text === 'string' && c.text.trim()) texts.push(c.text.trim())
      } else if (raw.type === 'result') {
        if (raw.is_error) error = (raw.errors ?? []).join('\n') || '오류'
        prompt.end()
      }
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err)
  } finally {
    signal?.removeEventListener('abort', onAbort)
    run.close()
  }
  if (signal?.aborted) error = error ?? '취소되었습니다'
  return { text: texts.join('\n\n'), sessionId, error }
}

// 판단을 모아 둔다. 사용자에게 넘긴 것(ask)은 사용자의 답으로 기록한다
function recording(gate: Gate, log: Logged[]): Gate {
  return async (req) => {
    const d = await gate(req)
    const tool = String(req.call.title ?? req.call.kind ?? '도구').slice(0, 80)
    log.push({ ...d, tool })
    return d
  }
}

export function report(name: string, result: { text: string; sessionId: string; error: string | null }, log: Logged[], asked: Array<{ tool: string; allowed: boolean }>): string {
  const auto = log.filter((l) => l.decision === 'allow')
  const lines = [
    result.text || '(답 없음)',
    '',
    `[WWG] ${name} 세션 ${result.sessionId || '-'} · 자동 허용 ${auto.filter((l) => l.by === 'rule').length}건, AI 검토 후 허용 ${auto.filter((l) => l.by === 'ai').length}건, 사용자 확인 ${asked.length}건`,
    ...auto.slice(0, 20).map((l) => `- ${l.tool}: ${l.note}`),
    ...asked.slice(0, 20).map((a) => `- ${a.tool}: 사용자가 ${a.allowed ? '허용' : '거절'}`),
  ]
  if (result.error) lines.push('', `오류: ${result.error}`)
  return lines.join('\n')
}

type ServerDeps = { def: AgentDef; index: SessionIndex; cwd: string; env: Record<string, string>; review: Reviewer; ask: Ask }

export function subagentTool({ def, index, cwd, env, review, ask }: ServerDeps) {
  return tool(
    DELEGATE_TOOL,
    `Delegate a self-contained coding task to ${def.name}, another coding agent, running in the same workspace folder. Write the task so it stands alone. Returns its final answer and a log of permission decisions. Its permission requests are reviewed automatically; risky ones are asked to the user.`,
    { task: z.string().min(1).describe(`The full task for ${def.name}`) },
    async ({ task }, extra) => {
      const log: Logged[] = []
      const asked: Array<{ tool: string; allowed: boolean }> = []
      const inner = recording(reviewGate(review), log)
      const sdk = acpSdk(def, index, inner)
      const askAndLog: Ask = async (name, input, o) => {
        const answer = await ask(name, input, o)
        asked.push({ tool: name, allowed: answer.behavior === 'allow' })
        return answer
      }
      const signal = (extra as { signal?: AbortSignal } | undefined)?.signal
      const result = await runSubagent({ sdk, task, cwd, env, ask: askAndLog, signal, name: def.name })
      return { content: [{ type: 'text' as const, text: report(def.name, result, log, asked) }], ...(result.error && !result.text ? { isError: true } : {}) }
    },
  )
}

// Claude 세션 하나에 붙이는 하위 에이전트 서버. 서버 이름은 에이전트 id라 도구는 mcp__<id>__delegate다
export function subagentServer(deps: ServerDeps): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({ name: deps.def.id, version: '0.1.0', tools: [subagentTool(deps)] })
}
