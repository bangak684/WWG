import { randomUUID } from 'node:crypto'
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { createSdkMcpServer, tool, type McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { WWG_VERSION } from '../shared/version'
import { subagentChoice, type SubagentSettings } from '../shared/subagents'
import { acpSdk } from './acp'
import type { MeterListener } from '../shared/turn-tokens'
import type { AgentDef, SessionIndex } from './agents'
import { reviewGate, type Decision, type Gate, type Reviewer } from './approval'
import type { AskResult } from './permissions'
import { createQueue } from './queue'
import { redactDiagnostic } from './redact'
import { interruption, resultError } from './turn-end'
import type { LibraryOptions, Sdk } from './sessions'

// 하위 에이전트의 권한 요청은 reviewGate가 판단하고, 물어야 하면 부른 Claude 세션의 권한 카드로 묻는다.

export type Ask = (toolName: string, input: Record<string, unknown>, opts: { signal: AbortSignal; toolUseID: string }) => Promise<AskResult>
export type Logged = Decision & { tool: string }
export const DELEGATE_TOOL = 'delegate'

type RunOptions = { sdk: Sdk; task: string; cwd: string; env: Record<string, string>; ask: Ask; signal?: AbortSignal; name: string; model?: string; onMeter?: MeterListener; onSession?: (sessionId: string) => void }
type RunResult = { text: string; sessionId: string; error: string | null; modelWarning?: string }

// 하위 에이전트 세션을 한 번 돌려 마지막 답을 모은다. 첫 결과가 오면 입력을 닫는다
export async function runSubagent({ sdk, task, cwd, env, ask, signal, name, model, onSession, onMeter }: RunOptions): Promise<RunResult> {
  if (signal?.aborted) return { text:'', sessionId:'', error:'취소되었습니다' }
  const prompt = createQueue<SDKUserMessage>()
  const run = sdk.query({
    prompt: prompt.iterable, onMeter,
    options: {
      cwd,
      env,
      // 같은 CLI가 같은 시각에 여러 건을 물어도 권한 카드가 겹치면 안 된다.
      canUseTool: (toolName: string, input: Record<string, unknown>, o: { signal: AbortSignal }) => ask(`${name} · ${toolName}`, input, { signal: o.signal, toolUseID: `${name}:${randomUUID()}` }),
    } as never,
  })
  const texts: string[] = []
  let sessionId = ''
  let error: string | null = null
  let modelWarning: string | undefined
  let sent = false, finished = false, closed = false
  const close = () => {
    if (closed) return
    closed = true
    prompt.end()
    try { run.close() } catch { error ??= '하위 에이전트 연결을 닫지 못했습니다.' }
  }
  signal?.addEventListener('abort', close, { once: true })
  if (signal?.aborted) close()
  try {
    for await (const m of run as AsyncIterable<SDKMessage>) {
      if (signal?.aborted) break
      const raw = m as unknown as { type: string; subtype?: string; session_id?: string; is_error?: boolean; errors?: unknown; stop_reason?: unknown; result?: unknown; message?: { content: unknown } }
      if (sessionId && raw.session_id != null && raw.session_id !== sessionId) continue
      if (raw.type === 'system' && raw.subtype === 'init') {
        if (sent) continue
        sessionId = raw.session_id ?? ''
        if (sessionId) onSession?.(sessionId)
        // ACP는 세션 초기화가 끝나야 모델을 고를 수 있다.
        if (model) {
          try {
            await run.setModel(model)
          } catch (err) {
            modelWarning = `모델 ${model}을 고르지 못해 기본 모델로 계속합니다. ${err instanceof Error ? err.message : String(err)}`
          }
        }
        if (signal?.aborted) break
        sent = true
        prompt.push({ type: 'user', message: { role: 'user', content: task }, parent_tool_use_id: null } as SDKUserMessage)
      } else if (sent && raw.type === 'assistant' && Array.isArray(raw.message?.content)) {
        for (const c of raw.message.content as Array<Record<string, unknown>>) if (c?.type === 'text' && typeof c.text === 'string' && c.text.trim()) texts.push(c.text.trim())
      } else if (raw.type === 'result') {
        if (!sent && !raw.is_error && (!raw.subtype || raw.subtype === 'success')) continue
        finished = true
        if (raw.is_error || (raw.subtype && raw.subtype !== 'success')) error = resultError(raw)
        else error = interruption(raw.stop_reason) ?? null
        if (!error && !texts.length && typeof raw.result === 'string' && raw.result.trim()) texts.push(raw.result.trim())
        break
      }
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err)
  } finally {
    signal?.removeEventListener('abort', close)
    close()
  }
  if (signal?.aborted) error = '취소되었습니다'
  else if (!finished) error ||= '결과를 받기 전에 하위 에이전트가 종료되었습니다.'
  if (error) error = redactDiagnostic(error)
  if (modelWarning) modelWarning = redactDiagnostic(modelWarning)
  return { text: texts.join('\n\n'), sessionId, error, modelWarning }
}

// 판단을 모아 둔다. 사용자에게 넘긴 것(ask)은 사용자의 답으로 기록한다
function recording(gate: Gate, log: Logged[]): Gate {
  return async (req) => {
    const d = await gate(req)
    const tool = redactDiagnostic(String(req.call.title ?? req.call.kind ?? '도구')).slice(0, 80)
    log.push({ ...d, tool })
    return d
  }
}

export function report(name: string, result: RunResult, log: Logged[], asked: Array<{ tool: string; allowed: boolean }>): string {
  const auto = log.filter((l) => l.decision === 'allow')
  const lines = [
    result.text || '(답 없음)',
    '',
    `[WWG] ${name} 세션 ${result.sessionId || '-'} · 자동 허용 ${auto.filter((l) => l.by === 'rule').length}건, AI 검토 후 허용 ${auto.filter((l) => l.by === 'ai').length}건, 사용자 확인 ${asked.length}건`,
    ...auto.slice(0, 20).map((l) => `- ${l.tool}: ${l.note}`),
    ...asked.slice(0, 20).map((a) => `- ${a.tool}: 사용자가 ${a.allowed ? '허용' : '거절'}`),
  ]
  if (result.modelWarning) lines.push(result.modelWarning)
  if (result.error) lines.push('', `오류: ${result.error}`)
  return lines.join('\n')
}

export function createLimiter(limit: number) {
  const waiting: Array<() => void> = []
  return async function run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted()
    if (limit > 0) limit--
    else await new Promise<void>((resolve, reject) => {
      const resume = () => {
        signal?.removeEventListener('abort', cancel)
        resolve()
      }
      const cancel = () => {
        waiting.splice(waiting.indexOf(resume), 1)
        reject(signal?.reason)
      }
      waiting.push(resume)
      signal?.addEventListener('abort', cancel, { once: true })
    })
    try {
      signal?.throwIfAborted()
      return await work()
    } finally {
      // 대기자가 있으면 새 호출이 앞서지 못하도록 자리를 바로 넘긴다.
      const next = waiting.shift()
      if (next) next()
      else limit++
    }
  }
}

type SessionDeps = { parentSignal?: () => AbortSignal; onMeter?: MeterListener; launch?: import('./coral').CoralLaunch; activity?: (id: symbol, working: boolean) => void; index: SessionIndex; beginDelegate?: (def: AgentDef) => () => void; cwd: string; env: Record<string, string>; review: Reviewer; ask: Ask; sessionId?: (def: AgentDef, id: string) => void; sessionDone?: (def: AgentDef, id: string, error?: string) => void }

type ServerDeps = SessionDeps & { def: AgentDef; role?: string; model?: string; limit: ReturnType<typeof createLimiter> }

export function subagentTool({ def, index, beginDelegate, parentSignal, activity, cwd, env, review, ask, role, model, limit, sessionId, sessionDone, onMeter, launch }: ServerDeps) {
  return tool(
    DELEGATE_TOOL,
    `같은 작업 폴더에서 ${def.name}에 독립된 작업을 맡깁니다. 작업에 필요한 내용을 모두 적으세요. 최종 답변과 권한 판단 기록을 돌려줍니다. 권한 요청은 자동으로 검토하고 위험한 요청은 사용자에게 묻습니다.${role ? ` 맡길 일: ${role}` : ''}`,
    { task: z.string().min(1).describe(`${def.name}에 맡길 작업 전체`) },
    async ({ task }, extra) => {
      const log: Logged[] = []
      const asked: Array<{ tool: string; allowed: boolean }> = []
      const inner = recording(reviewGate(review), log)
      const sdk = acpSdk(def, index, inner, true, launch)
      // 같은 부모 안의 다른 위임이 승인 대기 중이어도 이 작업은 계속 실행될 수 있다.
      const id = Symbol(def.id)
      let waiting = 0
      let finished = false
      const askAndLog: Ask = async (name, input, o) => {
        if (++waiting === 1) activity?.(id, false)
        try {
          const answer = await ask(name, input, o)
          asked.push({ tool: name, allowed: answer.behavior === 'allow' })
          return answer
        } finally {
          if (--waiting === 0 && !finished && !signal?.aborted) activity?.(id, true)
        }
      }
      const call = (extra as { signal?: AbortSignal } | undefined)?.signal
      const parent = parentSignal?.()
      const signal = parent && call ? AbortSignal.any([parent, call]) : parent ?? call
      const result: RunResult = await limit(async () => {
        const finish = beginDelegate?.(def)
        try {
          activity?.(id, true)
          return await runSubagent({ sdk, task, cwd, env, ask: askAndLog, signal, name: def.name, model, onMeter, onSession: (id) => sessionId?.(def, id) })
        } finally {
          finished = true
          activity?.(id, false)
          finish?.()
        }
      }, signal).catch((err: unknown) => ({
        sessionId:'', text:'', error:signal?.aborted ? '취소되었습니다' :
          err instanceof Error ? redactDiagnostic(err.message) || '위임 실패' : '위임 실패',
      }))
      if (result.sessionId) sessionDone?.(def, result.sessionId, result.error ?? undefined)
      return { content: [{ type: 'text' as const, text: report(def.name, result, log, asked) }], ...(result.error && { isError: true }) }
    },
  )
}

// Claude 세션 하나에 붙이는 하위 에이전트 서버. 서버 이름은 에이전트 id라 도구는 mcp__<id>__delegate다
export function subagentServer(deps: ServerDeps): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({ name: deps.def.id, version: WWG_VERSION, tools: [subagentTool(deps)] })
}

// 부모 Claude 세션이 띄운 하위 세션의 session id를 모은다. 세션 키를 매번 새로 받으므로 현재 부모를 읽는다
function idTracker(current: () => string | undefined, record: (parent: string, def: AgentDef, sessionId: string) => void) {
  return (def: AgentDef, sessionId: string) => {
    const parent = current()
    if (parent) record(parent, def, sessionId)
  }
}

export type SubagentRecord = { parent: string; def: AgentDef; sessionId: string }

export function subagentOptions(defs: AgentDef[], settings: SubagentSettings, deps: SessionDeps): Pick<LibraryOptions, 'append' | 'mcpServers'> {
  if (settings.mode === 'off') return {}
  const limit = createLimiter(settings.limit)
  const roles: string[] = []
  const mcpServers: Record<string, McpSdkServerConfigWithInstance> = {}
  for (const def of defs) {
    const choice = subagentChoice(settings, def.id)
    if (!(choice.enabled ?? def.subagent)) continue
    const role = choice.role.trim()
    roles.push(`- ${def.name} (mcp__${def.id}__delegate)${role ? `: ${role}` : ''}`)
    mcpServers[def.id] = subagentServer({ ...deps, def, role, model: choice.model.trim(), limit })
  }
  if (!roles.length) return {}
  if (settings.mode !== 'active') return { mcpServers }
  const append = [
    '사용자가 단독 처리를 원하면 위임하지 마세요. 이번 요청에 WWG가 발급한 wwg_ticket이 있으면 WWG 리드 지침을 따르고, 같은 작업을 아래 도구에 중복 배정하지 마세요.',
    '그 밖에 조사, 코드 읽기, 검토, 테스트 실행처럼 서로 독립된 일은 아래 CLI에 나눠 맡기세요. 여러 건이면 한꺼번에 맡기고 결과를 받아 직접 확인한 뒤 답하세요.',
    '한 줄로 끝나는 일이나 파일 하나를 고치는 일은 직접 하세요.',
    ...roles,
  ].join('\n')
  return { mcpServers, append }
}
