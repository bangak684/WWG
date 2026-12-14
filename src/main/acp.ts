import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type { AgentDef, SessionIndex } from './agents'
import { autoGate, recordApproval, type Gate } from './approval'
import { createQueue } from './queue'
import type { Sdk } from './sessions'

// ACP(Agent Client Protocol) 에이전트를 Claude SDK와 같은 모양으로 보이게 한다.
// 세션 관리와 화면은 Claude SDK 메시지 모양만 알고, 여기서 ACP의 JSON-RPC(한 줄에 하나)를 그 모양으로 바꾼다.

type Json = Record<string, unknown>

// 라이브러리 요약은 새 세션의 첫 글 앞에 이 표시로 감싸 붙인다. ACP에는 시스템 프롬프트가 없다.
// 지난 기록을 다시 받을 때는 떼어 내고 보여 준다
const LIB_OPEN = '<wwg-library>'
const LIB_CLOSE = '</wwg-library>'
export const withLibrary = (intro: string, text: string): string => (intro ? `${LIB_OPEN}\n${intro}\n${LIB_CLOSE}\n\n${text}` : text)
export const withoutLibrary = (text: string): string => text.replace(new RegExp(`${LIB_OPEN}[\\s\\S]*?${LIB_CLOSE}\\s*`, 'g'), '')
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

// ACP의 도구 종류를 화면이 아는 도구 이름으로 바꾼다. 작업 기록 요약의 편집/명령/읽기/검색 분류가 그대로 맞는다
const KIND_NAME: Record<string, string> = { read: 'Read', edit: 'Edit', delete: 'Edit', move: 'Edit', search: 'Grep', execute: 'Bash', fetch: 'WebFetch' }

export function toolOf(call: Json): { name: string; input: Record<string, unknown> } {
  const title = typeof call.title === 'string' ? call.title : ''
  return { name: KIND_NAME[String(call.kind)] ?? '도구', input: isObj(call.rawInput) ? call.rawInput : title ? { description: title } : {} }
}

// ACP 규격의 오류 번호 -32000은 로그인이 필요하다는 뜻이다(Antigravity는 'Authentication required'로 답한다)
export const AUTH_REQUIRED = -32000
export function errorText(error: Json): string {
  const message = String(error.message ?? '에이전트 오류')
  return error.code === AUTH_REQUIRED ? `로그인이 필요합니다 (${message})` : message
}

// 글 조각 하나({type:'text'}) 또는 도구 결과 목록({type:'content'|'diff'|...}[])에서 글만 모은다
function textOf(content: unknown): string {
  if (isObj(content)) return content.type === 'text' && typeof content.text === 'string' ? content.text : ''
  if (!Array.isArray(content)) return ''
  return content
    .map((c) => (!isObj(c) ? '' : c.type === 'content' ? textOf(c.content) : c.type === 'diff' && typeof c.path === 'string' ? `${c.path} 변경` : ''))
    .filter(Boolean)
    .join('\n')
}

// 승인은 '이번 한 번'만 고른다. 그 선택지가 없다고 '항상 허용'으로 넓히지 않는다
export function pickOption(options: unknown, allow: boolean): unknown {
  const list = Array.isArray(options) ? options.filter(isObj) : []
  return list.find((o) => o.kind === (allow ? 'allow_once' : 'reject_once'))?.optionId
}

// session/update 알림을 받아 Claude SDK 메시지 모양으로 내보낸다. live가 아닐 때(지난 기록을 다시 받는 중)는 글자 단위 조각을 내보내지 않는다
export function createTranslator(emit: (msg: SDKMessage) => void, live: () => boolean) {
  let text = '' // 아직 내보내지 않은 응답 글
  let userText = '' // 지난 기록의 사용자 글
  let plans = 0
  let costUsd: number | undefined
  let context: { totalTokens: number; maxTokens: number; percentage: number } | undefined
  const models = new Map<string, { inputTokens: number; outputTokens: number; cacheReadInputTokens: number; cacheCreationInputTokens: number }>()
  const calls = new Map<string, Json>()
  const notes = new Map<string, string>() // WWG가 대신 답한 권한 요청. 도구 결과 앞에 보인다
  const out = (msg: Json) => emit({ parent_tool_use_id: null, ...msg } as unknown as SDKMessage)
  const flush = () => {
    const said = withoutLibrary(userText)
    if (said.trim()) out({ type: 'user', message: { role: 'user', content: said } })
    if (text.trim()) out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
    userText = ''
    text = ''
  }
  const toolUse = (id: string, name: string, input: unknown) => out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } })

  return {
    flush,
    async getContextUsage() {
      if (!context) throw new Error('컨텍스트 사용량을 받지 못했습니다')
      return context
    },
    result(response: unknown, model: string) {
      flush()
      // session/prompt는 차례별 토큰을 주지만 usage_update의 비용은 이미 누적값이다
      const usage = isObj(response) && isObj(response.usage) ? response.usage : {}
      const { inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens } = usage
      if ([inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens].some(isCount)) {
        const prev = models.get(model)
        models.set(model, {
          inputTokens: (prev?.inputTokens ?? 0) + (isCount(inputTokens) ? inputTokens : 0),
          outputTokens: (prev?.outputTokens ?? 0) + (isCount(outputTokens) ? outputTokens : 0),
          cacheReadInputTokens: (prev?.cacheReadInputTokens ?? 0) + (isCount(cachedReadTokens) ? cachedReadTokens : 0),
          cacheCreationInputTokens: (prev?.cacheCreationInputTokens ?? 0) + (isCount(cachedWriteTokens) ? cachedWriteTokens : 0),
        })
      }
      out({
        type: 'result', subtype: 'success', is_error: false, result: '',
        ...(costUsd !== undefined && { total_cost_usd: costUsd }),
        ...(models.size && { modelUsage: Object.fromEntries(models) }),
      })
    },
    call: (id: string): Json => calls.get(id) ?? {},
    note: (id: string, text: string): void => void notes.set(id, text),
    update(u: unknown): void {
      if (!isObj(u)) return
      switch (u.sessionUpdate) {
        case 'usage_update': {
          const { used, size, cost } = u
          if (isCount(used) && isCount(size) && size > 0) context = { totalTokens: used, maxTokens: size, percentage: Math.min(100, used / size * 100) }
          if (isObj(cost) && cost.currency === 'USD' && typeof cost.amount === 'number' && Number.isFinite(cost.amount) && cost.amount >= 0) costUsd = cost.amount
          return
        }
        case 'agent_message_chunk': {
          const piece = textOf(u.content)
          if (!piece) return
          if (userText) flush()
          text += piece
          if (live()) out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: piece } } })
          return
        }
        case 'user_message_chunk':
          // 실시간으로 보낸 글은 화면이 이미 보여 준다. 에이전트가 되울려 보내도 지난 기록을 다시 받을 때만 항목으로 만든다
          if (live()) return
          if (text) flush()
          userText += textOf(u.content)
          return
        case 'tool_call':
        case 'tool_call_update': {
          if (typeof u.toolCallId !== 'string') return
          const known = calls.get(u.toolCallId)
          const call = { ...known, ...u }
          calls.set(u.toolCallId, call)
          const draw = !known || isObj(u.rawInput) // 처음 볼 때, 그리고 입력이 뒤늦게 올 때 도구 줄을 (다시) 그린다
          const done = u.status === 'completed' || u.status === 'failed'
          if (!draw && !done) return
          flush()
          if (draw) {
            const tool = toolOf(call)
            toolUse(u.toolCallId, tool.name, tool.input)
          }
          if (!done) return
          const raw = call.rawOutput
          const output = textOf(call.content) || (typeof raw === 'string' ? raw : raw === undefined ? '' : (JSON.stringify(raw, null, 2) ?? ''))
          const note = notes.get(u.toolCallId)
          const result = note ? `[${note}]${output ? `\n${output}` : ''}` : output
          out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: u.toolCallId, content: result, is_error: u.status === 'failed' }] } })
          return
        }
        case 'plan': {
          flush()
          // 계획은 할 일 목록으로 보여 준다. 오른쪽 '할 일'이 TodoWrite 모양을 읽는다
          const todos = (Array.isArray(u.entries) ? u.entries : []).filter(isObj).map((e) => ({
            content: String(e.content ?? ''),
            status: e.status === 'completed' || e.status === 'in_progress' ? e.status : 'pending',
            activeForm: String(e.content ?? ''),
          }))
          toolUse(`plan:${plans++}`, 'TodoWrite', { todos })
          return
        }
      }
    },
  }
}

export type ModelOption = { id: string; current: string | null; choices: { value: string; displayName: string; description: string }[] }

// 세션이 알려 주는 설정(session/new 등의 configOptions) 가운데 모델 고르기만 읽는다. 묶음으로 온 선택지는 편다
export function modelOption(result: unknown): ModelOption | null {
  const list = isObj(result) && Array.isArray(result.configOptions) ? result.configOptions.filter(isObj) : []
  const opt = list.find((o) => o.category === 'model' && o.type === 'select' && typeof o.id === 'string')
  if (!opt) return null
  const flat = (Array.isArray(opt.options) ? opt.options : []).filter(isObj).flatMap((o) => (Array.isArray(o.options) ? o.options.filter(isObj) : [o]))
  return {
    id: opt.id as string,
    current: typeof opt.currentValue === 'string' ? opt.currentValue : null,
    choices: flat.filter((o) => typeof o.value === 'string').map((o) => ({ value: o.value as string, displayName: String(o.name ?? o.value), description: String(o.description ?? '') })),
  }
}

const errorResult = (text: string): SDKMessage => ({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [text] }) as unknown as SDKMessage
const state = (value: 'idle' | 'running'): SDKMessage => ({ type: 'system', subtype: 'session_state_changed', state: value }) as unknown as SDKMessage

// gate가 있으면 권한 요청을 먼저 gate에 묻는다. 'ask'일 때만 사용자 카드(canUseTool)로 넘긴다.
// approval이 'auto'인 에이전트는 따로 주지 않아도 autoGate를 쓴다
export function acpSdk(def: AgentDef, index: SessionIndex, gate: Gate | undefined = def.approval === 'auto' ? autoGate : undefined): Sdk {
  return {
    listSessions: async ({ dir }) => index.list(def.id, dir).map((s) => ({ sessionId: s.sessionId, summary: s.title, lastModified: s.lastModified })),
    renameSession: async (sessionId, title) => index.rename(def.id, sessionId, title),
    deleteSession: async (sessionId) => index.remove(def.id, sessionId),
    // 기록 파일을 직접 읽지 않는다. 세션을 열면 에이전트가 session/load로 기록을 다시 보내 준다
    getSessionMessages: async () => [],
    query({ prompt, options }) {
      const cwd = options.cwd ?? process.cwd()
      const out = createQueue<SDKMessage>()
      const aborter = new AbortController()
      const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
      let nextId = 1
      let sessionId = ''
      let live = false
      let closed = false
      let finished = false // 입력이 끝나 스스로 프로세스를 닫는 중
      let dead: Error | null = null
      let fatal: Error | null = null // 이 실행을 끝낸 오류. 다 읽은 뒤 던져서 세션을 '오류' 상태로 만든다
      let stderr = ''
      let model: ModelOption | null = null // 에이전트가 모델을 고를 수 있다고 알려 준 경우에만 있다
      const sp = options.systemPrompt
      let intro = !options.resume && typeof sp === 'object' && !Array.isArray(sp) && sp.type === 'preset' ? (sp.append ?? '') : ''
      const tr = createTranslator((m) => out.push(m), () => live)

      const proc = spawn(def.command, def.args, { cwd, env: options.env as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'pipe'] })
      proc.stdin.on('error', () => {}) // 죽은 프로세스에 쓰다 난 오류는 exit에서 다룬다
      proc.stderr.on('data', (d) => {
        stderr = (stderr + String(d)).slice(-2000)
      })

      const write = (msg: Json) => {
        if (!dead && !closed) proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
      }
      const request = (method: string, params: Json) =>
        new Promise<unknown>((resolve, reject) => {
          if (dead) return reject(dead)
          const id = nextId++
          waiting.set(id, { resolve, reject })
          write({ id, method, params })
        })
      const failAll = (err: Error) => {
        for (const w of waiting.values()) w.reject(err)
        waiting.clear()
      }
      // 이 실행을 오류로 끝낸다. 남은 응답 글을 먼저 내보낸다
      const fail = (err: Error) => {
        if (closed || finished || fatal) return
        tr.flush()
        fatal = err
        out.end()
      }
      // 프로세스가 죽으면 오류를 한 번 알리고 이 실행을 끝낸다. 다음 전송은 새 프로세스로 이어 한다
      const die = (err: Error) => {
        if (dead) return
        dead = err
        fail(err)
        out.end()
        failAll(err)
      }
      proc.on('error', (e: NodeJS.ErrnoException) => die(new Error(e.code === 'ENOENT' ? `명령을 찾을 수 없습니다: ${def.command}\n${def.name}를 설치했는지 확인하세요.` : e.message)))
      proc.on('exit', (code) => die(new Error(`${def.name} 프로세스가 끝났습니다 (code ${code})${stderr.trim() ? `\n${stderr.trim().slice(-500)}` : ''}`)))

      const decide = async (params: Json): Promise<Json> => {
        // 모델 목록만 묻는 임시 실행에는 도구를 쓸 권한이 필요 없다.
        if (options.persistSession === false) return { outcome: 'cancelled' }
        const asked = isObj(params.toolCall) ? params.toolCall : {}
        const id = typeof asked.toolCallId === 'string' ? asked.toolCallId : `permission:${nextId++}`
        const call = { ...tr.call(id), ...asked }
        const tool = toolOf(call)
        let input = tool.input
        if (gate) {
          const verdict = await gate({ call, cwd, signal: aborter.signal }).catch((err: unknown) => ({ decision: 'ask' as const, note: `자동 판단 실패: ${err instanceof Error ? err.message : String(err)}` }))
          // 고를 선택지가 없으면(예: '이번 한 번'이 없음) 넓히지 않고 사용자에게 묻는다
          const optionId = verdict.decision === 'ask' ? undefined : pickOption(params.options, verdict.decision === 'allow')
          recordApproval({ agent: def.id, sessionId, dir: cwd, tool: `${tool.name} ${String(call.title ?? '')}`.trim(), decision: optionId === undefined ? 'ask' : verdict.decision, by: 'by' in verdict ? verdict.by : 'rule', note: verdict.note })
          if (optionId !== undefined) {
            tr.note(id, verdict.note)
            return { outcome: 'selected', optionId }
          }
          input = { ...input, 'WWG 검토': verdict.note }
        }
        const answer = options.canUseTool ? await options.canUseTool(tool.name, input, { signal: aborter.signal, toolUseID: id } as never) : { behavior: 'deny' }
        const optionId = pickOption(params.options, answer?.behavior === 'allow')
        return optionId === undefined ? { outcome: 'cancelled' } : { outcome: 'selected', optionId }
      }

      createInterface({ input: proc.stdout }).on('line', (line) => {
        let msg: unknown
        try {
          msg = JSON.parse(line)
        } catch {
          return // 프로토콜이 아닌 줄(로그)은 건너뛴다
        }
        if (!isObj(msg)) return
        if (typeof msg.method !== 'string') {
          const w = typeof msg.id === 'number' ? waiting.get(msg.id) : undefined
          if (!w) return
          waiting.delete(msg.id as number)
          if (isObj(msg.error)) w.reject(new Error(errorText(msg.error)))
          else w.resolve(msg.result)
          return
        }
        const params = isObj(msg.params) ? msg.params : {}
        if (msg.method === 'session/update') {
          try {
            tr.update(params.update)
          } catch (err) {
            console.error('WWG: ACP 알림 처리 실패', err)
          }
        } else if (msg.id !== undefined && msg.method === 'session/request_permission') {
          const id = msg.id
          void decide(params).then(
            (outcome) => write({ id, result: { outcome } }),
            () => write({ id, result: { outcome: { outcome: 'cancelled' } } }),
          )
        } else if (msg.id !== undefined) {
          // 파일·터미널 대행은 맡지 않는다고 알렸다. 그래도 오면 없는 메서드라고 답한다
          write({ id: msg.id, error: { code: -32601, message: 'Method not found' } })
        }
      })

      const run = async () => {
        const init = await request('initialize', {
          protocolVersion: 1,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: 'wwg', title: 'WWG', version: '0.1.0' },
        })
        if (options.resume) {
          const caps = isObj(init) && isObj(init.agentCapabilities) ? init.agentCapabilities : {}
          if (caps.loadSession !== true) throw new Error(`${def.name}는 지난 세션 이어 하기를 지원하지 않습니다.`)
          model = modelOption(await request('session/load', { sessionId: options.resume, cwd, mcpServers: [] }))
          sessionId = options.resume
          tr.flush()
        } else {
          const created = await request('session/new', { cwd, mcpServers: [] })
          if (!isObj(created) || typeof created.sessionId !== 'string') throw new Error(`${def.name}가 세션을 만들지 못했습니다.`)
          sessionId = created.sessionId
          model = modelOption(created)
        }
        live = true
        out.push({ type: 'system', subtype: 'init', session_id: sessionId, model: model?.current ?? null, permissionMode: null } as unknown as SDKMessage)
        out.push(state('idle'))
        for await (const user of prompt) {
          const text = typeof user.message.content === 'string' ? user.message.content : ''
          try {
            index.touch({ agent: def.id, sessionId, dir: cwd, title: text.trim().slice(0, 60), lastModified: Date.now() })
          } catch (err) {
            console.error('WWG: 세션 목록 저장 실패', err) // 목록에 안 보일 뿐 대화는 계속한다
          }
          out.push(state('running'))
          try {
            const sent = withLibrary(intro, text)
            intro = '' // 한 번만 붙인다. 실패해도 에이전트가 이미 받았을 수 있다
            const response = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: sent }] })
            tr.result(response, model?.current ?? def.id)
          } catch (err) {
            tr.flush()
            out.push(errorResult(err instanceof Error ? err.message : String(err)))
          }
          out.push(state('idle'))
        }
      }
      void run()
        .catch((err) => {
          // 프로세스가 죽어서 난 오류면 die가 이미 알렸다
          if (!dead) fail(new Error(`${err instanceof Error ? err.message : String(err)}\n터미널에서 \`${def.command}\`를 실행해 로그인과 설정을 확인하세요.`))
        })
        .finally(() => {
          finished = true
          out.end()
          proc.kill()
        })

      return {
        async *[Symbol.asyncIterator]() {
          yield* out.iterable
          if (fatal && !closed) throw fatal
        },
        interrupt: async () => {
          write({ method: 'session/cancel', params: { sessionId } })
          return undefined
        },
        // 모델은 에이전트가 고를 수 있다고 알려 준 경우(OpenCode 등)에만 바꾼다. 권한 모드는 각 에이전트의 자기 설정을 따른다
        supportedModels: async () => model?.choices ?? [],
        setModel: async (value?: string) => {
          if (!model || !value) throw new Error(`${def.name}의 모델은 그 에이전트의 설정에서 바꿉니다`)
          const id = model.id
          model = modelOption(await request('session/set_config_option', { sessionId, configId: id, value })) ?? { ...model, current: value }
        },
        setPermissionMode: async () => {
          throw new Error(`${def.name}의 권한 모드는 그 에이전트의 설정에서 바꿉니다`)
        },
        getContextUsage: tr.getContextUsage,
        close() {
          closed = true
          aborter.abort()
          out.end()
          proc.kill()
          failAll(new Error('닫힘'))
        },
      }
    },
  }
}
