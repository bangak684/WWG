import type { CoralLaunch } from './coral'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { catalogMatch } from '../shared/agent-catalog'
import { WWG_VERSION } from '../shared/version'
import { promptTokens, type TurnTokens } from '../shared/turn-tokens'
import { compactReason } from '../shared/compaction'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type { AgentDef, SessionIndex } from './agents'
import { autoGate, recordApproval, type Gate } from './approval'
import { createQueue } from './queue'
import type { Sdk } from './sessions'
import { pictureOf } from '../shared/pictures'
import { outputPictures, toolPicturePath, toolPictures } from '../shared/toolPictures'
import { resourceLink } from '../shared/links'
import { isEffort, isMode } from './validate'
import { AcpPermissions } from './acp-modes'
import { dshOverlay, dshStream } from './dsh-stream'
import type { PermissionModeChoice } from '../shared/types'

// ACP(Agent Client Protocol) 에이전트를 Claude SDK와 같은 모양으로 보이게 한다.
// 세션 관리와 화면은 Claude SDK 메시지 모양만 알고, 여기서 ACP의 JSON-RPC(한 줄에 하나)를 그 모양으로 바꾼다.

type Json = Record<string, unknown>

// 라이브러리 요약은 새 세션의 첫 글 앞에 이 표시로 감싸 붙인다. ACP에는 시스템 프롬프트가 없다.
// 지난 기록을 다시 받을 때는 떼어 내고 보여 준다
const LIB_OPEN = '<wwg-library>'
const LIB_CLOSE = '</wwg-library>'
const hideLink = (s: string) => s.replace(/\/mcp\/[0-9a-f]{64}/g, '/mcp/[hidden]')
export const withLibrary = (intro: string, text: string): string => (intro ? `${LIB_OPEN}\n${intro}\n${LIB_CLOSE}\n\n${text}` : text)
export const withoutLibrary = (text: string): string => text.replace(new RegExp(`${LIB_OPEN}[\\s\\S]*?${LIB_CLOSE}\\s*`, 'g'), '')
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
// Codex ACP는 프로세스별 설정을 받는다. 사용자 전역 설정과 다른 CLI 환경은 수정하지 않는다.
export function acpEnv(def: AgentDef, env: NodeJS.ProcessEnv, threshold?: number | null): NodeJS.ProcessEnv {
  // 선택한 에이전트의 자식 프로세스에만 호환 설정을 적용한다.
  switch (catalogMatch(def)?.id) {
    case 'auggie': return { ...env, AUGMENT_DISABLE_AUTO_UPDATE:'1' }
    case 'factory-droid': return { ...env, DROID_DISABLE_AUTO_UPDATE:'true', FACTORY_DROID_AUTO_UPDATE_ENABLED:'false' }
    case 'gjc': return { ...env, GJC_ACP_PERMISSION_MODE:'prompt' }
    case 'vtcode': return { ...env, VT_ACP_ENABLED:'1', VT_ACP_ZED_ENABLED:'1' }
  }
  if (def.id !== 'codex' || !threshold || !def.args.some((a) => a.startsWith('@agentclientprotocol/codex-acp@'))) return env
  try {
    const current: unknown = JSON.parse(env.CODEX_CONFIG || '{}')
    if (!isObj(current)) return env
    return { ...env, CODEX_CONFIG: JSON.stringify({ ...current, model_auto_compact_token_limit: threshold }) }
  } catch { return env }
}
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
    .map((c) => (!isObj(c) ? '' : c.type === 'content' ? textOf(c.content) : c.type === 'text' ? textOf(c) : c.type === 'diff' && typeof c.path === 'string' ? `${c.path} 변경` : ''))
    .filter(Boolean)
    .join('\n')
}

// Codex ACP는 지난 첨부를 [@image](data:image/...)라는 글로 보낸다.
// 일반 주소는 그대로 두고 이미지 데이터는 기존 첨부 저장소로 보낸다.
function takeReplayImages(text: string, images: Json[]): string {
  if (!text.includes('[@image](data:image/')) return text
  const body = text.replace(/\[@image\]\((data:image\/[^)\r\n]*)(?:\)|(?=[\r\n]|$))/g, (_, url: string) => {
    images.push({ type: 'image', source: { type: 'url', url } })
    return ''
  })
  // 본문의 짧은 조각이 큰 원본 문자열을 계속 참조하지 않게 한다.
  return body ? structuredClone(body) : ''
}

// 승인은 '이번 한 번'만 고른다. 그 선택지가 없다고 '항상 허용'으로 넓히지 않는다
export function pickOption(options: unknown, allow: boolean): unknown {
  const list = Array.isArray(options) ? options.filter(isObj) : []
  return list.find((o) => o.kind === (allow ? 'allow_once' : 'reject_once'))?.optionId
}

// session/update 알림을 받아 Claude SDK 메시지 모양으로 내보낸다. live가 아닐 때(지난 기록을 다시 받는 중)는 글자 단위 조각을 내보내지 않는다
export function createTranslator(emit: (msg: SDKMessage) => void, live: () => boolean, onContext?: (usage: import('../shared/context-window').ContextSample) => void, onUsage?: (sample: TurnTokens, interim?: boolean) => void) {
  let text = '' // 아직 내보내지 않은 응답 글
  let userText = '' // 지난 기록의 사용자 글
  let userImages: Json[] = []
  let plans = 0
  let supportsCompact = false
  let interim: Json | undefined
  let costUsd: number | undefined
  let context: { totalTokens: number; maxTokens: number; percentage: number } | undefined
  const models = new Map<string, { inputTokens: number; outputTokens: number; cacheReadInputTokens: number; cacheCreationInputTokens: number }>()
  const calls = new Map<string, Json>()
  const notes = new Map<string, string>() // WWG가 대신 답한 권한 요청. 도구 결과 앞에 보인다
  const out = (msg: Json) => emit({ parent_tool_use_id: null, ...msg } as unknown as SDKMessage)
  const flush = () => {
    // 여러 조각으로 나뉘어 온 링크도 본문·목표·토큰 계산에 남기지 않는다.
    const said = withoutLibrary(takeReplayImages(userText, userImages))
    if (userImages.length || said.trim()) {
      const content = userImages.length ? [...userImages, ...(said.trim() ? [{ type: 'text', text: said }] : [])] : said
      out({ type: 'user', message: { role: 'user', content } })
    }
    userImages = []
    if (text.trim()) out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
    userText = ''
    text = ''
  }
  const toolUse = (id: string, name: string, input: unknown) => out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } })

  return {
    flush,
    resetUsage: () => { interim = undefined },
    canCompact: () => supportsCompact,
    currentContext: () => context,
    clearContext: () => { context = undefined },
    async getContextUsage() {
      if (!context) throw new Error('컨텍스트 사용량을 받지 못했습니다')
      return context
    },
    result(response: unknown, model: string) {
      flush()
      // session/prompt는 차례별 토큰을 주지만 usage_update의 비용은 이미 누적값이다
      const final = isObj(response) && isObj(response.usage) ? response.usage : undefined
      const usage = (final && promptTokens(final) ? final : interim) ?? {}
      interim = undefined
      const { inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens } = usage
      const reported = promptTokens(usage)
      if (reported && usage === final) onUsage?.(reported)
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
        case 'available_commands_update':
          supportsCompact = Array.isArray(u.availableCommands) && u.availableCommands.some((c) =>
            isObj(c) && (c.name === 'compact' || c.name === '/compact'))
          break
        case 'usage_update': {
          const { used, size, cost } = u
          const sample = live() && promptTokens(u.turnUsage ?? u.usage)
          if (sample) {
            const counters = u.turnUsage ?? u.usage
            if (isObj(counters)) interim = counters
            onUsage?.(sample, true)
          }
          if (isCount(used) && isCount(size) && size > 0) {
            context = { totalTokens: used, maxTokens: size, percentage: Math.min(100, used / size * 100) }
            onContext?.(context)
          } else if (isCount(used) && size == null) {
            context = undefined
            onContext?.({ totalTokens: used })
          }
          if (isObj(cost) && cost.currency === 'USD' && typeof cost.amount === 'number' && Number.isFinite(cost.amount) && cost.amount >= 0) costUsd = cost.amount
          return
        }
        case 'agent_message_chunk': {
          if (pictureOf(u.content) || resourceLink(u.content)) {
            flush()
            out({ type: 'assistant', message: { role: 'assistant', content: [u.content] } })
            return
          }
          const piece = textOf(u.content)
          if (!piece) return
          if (userText || userImages.length) flush()
          text += piece
          if (live()) out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: piece } } })
          return
        }
        case 'user_message_chunk':
          // 실시간으로 보낸 글은 화면이 이미 보여 준다. 에이전트가 되울려 보내도 지난 기록을 다시 받을 때만 항목으로 만든다
          if (live()) return
          if (text) flush()
          if (isObj(u.content) && u.content.type === 'image' && pictureOf(u.content)) {
            userText = takeReplayImages(userText, userImages)
            userImages.push(u.content)
          } else {
            const piece = textOf(u.content)
            // 한글 설명과 합치면 수 MB의 ASCII 데이터까지 2바이트 문자열로 복제된다.
            if (piece.startsWith('[@image](data:image/') && piece.endsWith(')')) {
              userText = takeReplayImages(userText, userImages) + takeReplayImages(piece, userImages)
            } else userText += piece
          }
          return
        case 'tool_call':
        case 'tool_call_update': {
          if (typeof u.toolCallId !== 'string') return
          const known = calls.get(u.toolCallId)
          const done = u.status === 'completed' || u.status === 'failed'
          const start = u.sessionUpdate === 'tool_call' || typeof u.title === 'string' || typeof u.kind === 'string'
          const draw = (!known && start) || isObj(u.rawInput)
          // 완료 뒤에 오는 메타데이터만으로 도구를 다시 만들지 않는다. 추가 결과는 기존 줄에 반영한다.
          if (!known && !draw && (!done || (u.content == null && u.rawOutput === undefined))) return
          const call = { ...known, ...u }
          if (!done) calls.set(u.toolCallId, call)
          if (!draw && !done) return
          flush()
          if (draw) {
            const tool = toolOf(call)
            toolUse(u.toolCallId, tool.name, tool.input)
          }
          if (!done) return
          const raw = call.rawOutput
          // 일부 CLI는 이미지와 파일 링크를 rawOutput으로만 돌려준다.
          const attachments = (items: unknown) => (Array.isArray(items) ? items : [items])
            .map((item) => isObj(item) && item.type === 'content' ? item.content : item).filter((item) => pictureOf(item) || resourceLink(item))
          const files = attachments(call.content)
          const rawItems = isObj(raw) && Array.isArray(raw.content) ? raw.content : raw
          if (!files.length) files.push(...attachments(rawItems))
          const caption = textOf(call.content)
          const rawText = typeof raw === 'string' ? raw : textOf(rawItems)
          const refBlock = (ref: string) => ref.startsWith('data:')
            ? { type: 'image', source: { type: 'url', url: ref } }
            : { type: 'resource_link', uri: ref }
          const hasAttachments = files.length > 0
          if (u.status === 'completed' && !files.some(file => pictureOf(file))) {
            // 성공 문구가 원본 응답을 가리는 경우에만 글 속 그림을 별도로 찾는다.
            // 실제 로그에 남을 글은 toOps에서 처리한다.
            const paths = typeof raw === 'string'
              ? caption && caption !== raw ? toolPictures(raw).refs : []
              : outputPictures(raw)
            const read = call.kind === 'read' || (typeof call.title === 'string' && /^(?:view[_ -]?image|read[_ -]?image)\b/i.test(call.title))
            if (paths.length) files.push(...paths.map(refBlock))
            else if (read && isObj(call.rawInput)) {
              // 일부 이미지 읽기 도구는 성공 여부만 돌려주고 파일은 입력으로 명시한다.
              const path = call.rawInput.path ?? call.rawInput.file_path ?? call.rawInput.filePath
              const ref = typeof path === 'string' && toolPicturePath(path, true)
              if (ref && !toolPictures(caption || rawText).refs.length) files.push(refBlock(ref))
            }
          }
          const output = caption || rawText || (hasAttachments || raw === undefined || typeof raw === 'string' ||
            files.some(item => pictureOf(item)?.startsWith('data:')) ? '' : (JSON.stringify(raw, null, 2) ?? ''))
          const note = notes.get(u.toolCallId)
          const result = note ? `[${note}]${output ? `\n${output}` : ''}` : output
          const content = files.length ? [{ type: 'text', text: result }, ...files] : result
          out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: u.toolCallId, content, is_error: u.status === 'failed' }] } })
          // 승인 판단이 끝난 호출의 원문은 세션 수명 동안 보관할 필요가 없다.
          calls.delete(u.toolCallId)
          notes.delete(u.toolCallId)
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

export type ModelOption = { legacy?: true; id: string; current: string | null; choices: { value: string; displayName: string; description: string }[] }

function selectOption(result: unknown, category: 'model' | 'thought_level'): ModelOption | null {
  const list = isObj(result) && Array.isArray(result.configOptions) ? result.configOptions.filter(isObj) : []
  const aliases = category === 'model' ? ['model','model_id'] : ['thought_level','reasoning_effort','thinking_level']
  const selects = list.filter(o => o.type === 'select' && typeof o.id === 'string')
  const opt = selects.find(o => o.category === category) ?? selects.find(o => o.category == null && aliases.includes(String(o.id)))
  if (!opt) return null
  // dsh는 같은 모델을 여러 공급자에서 제공한다. ACP 선택 값은 그대로 두고 표시 이름만 구분한다.
  const choices: ModelOption['choices'] = []
  for (const group of (Array.isArray(opt.options) ? opt.options : []).filter(isObj)) {
    const provider = category !== 'model' || !Array.isArray(group.options) ? ''
      : group.group === 'deepseek-official' ? 'DeepSeek 공식'
        : group.group === 'opencode-go' ? 'OpenCode Go' : group.group === 'wwg-coralbricks' ? 'CoralBricks' : ''
    const entries = Array.isArray(group.options) ? group.options.filter(isObj) : [group]
    for (const entry of entries) {
      if (typeof entry.value !== 'string') continue
      const name = String(entry.name ?? entry.value)
      const displayName = provider && !name.startsWith(provider) ? `${provider} · ${name}` : name
      choices.push({ value: entry.value, displayName, description: String(entry.description ?? '') })
    }
  }
  return {
    id: opt.id as string,
    current: typeof opt.currentValue === 'string' ? opt.currentValue : null,
    choices,
  }
}

export function modelOption(result: unknown): ModelOption | null {
  const modern = selectOption(result,'model')
  if (modern?.choices.length) return modern
  // 일부 이전 ACP 구현은 models만 제공한다. 이때만 구형 모델 전환 방식을 사용한다.
  const legacy = isObj(result) && isObj(result.models) ? result.models : null
  if (!legacy || !Array.isArray(legacy.availableModels)) return modern
  const choices = legacy.availableModels.filter(isObj).flatMap(m =>
    typeof m.modelId === 'string' && m.modelId ? [{ value:m.modelId, displayName:String(m.name ?? m.modelId), description:String(m.description ?? '') }] : [])
  if (!choices.length) return modern
  return { id:'model', legacy:true, current:typeof legacy.currentModelId === 'string' ? legacy.currentModelId : null, choices }
}

export function effortOption(result: unknown): ModelOption | null {
  const option = selectOption(result, 'thought_level')
  if (!option) return null
  option.choices = option.choices.filter((c) => isEffort(c.value))
  if (!option.choices.some((c) => c.value === option.current)) option.current = null
  return option
}

const errorResult = (text: string): SDKMessage => ({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [text] }) as unknown as SDKMessage
const state = (value: 'idle' | 'running'): SDKMessage => ({ type: 'system', subtype: 'session_state_changed', state: value }) as unknown as SDKMessage

// gate가 있으면 권한 요청을 먼저 gate에 묻는다. 'ask'일 때만 사용자 카드(canUseTool)로 넘긴다.
// approval이 'auto'인 에이전트는 따로 주지 않아도 autoGate를 쓴다
export function acpSdk(def: AgentDef, index: SessionIndex, gate: Gate | undefined = def.approval === 'auto' ? autoGate : undefined, delegated = false, launch?: CoralLaunch): Sdk {
  return {
    listSessions: async ({ dir }) => index.list(def.id, dir).map((s) => ({ sessionId: s.sessionId, summary: s.title, lastModified: s.lastModified, ...(s.subagent === true ? { subagent: true } : {}) })),
    renameSession: async (sessionId, title) => index.rename(def.id, sessionId, title),
    deleteSession: async (sessionId) => index.remove(def.id, sessionId),
    // 기록 파일을 직접 읽지 않는다. 세션을 열면 에이전트가 session/load로 기록을 다시 보내 준다
    getSessionMessages: async () => [],
    query({ prompt, options, acpEffort, acpMode, delegated: child, compact, onContext, onUsage, onMeter, initialPrompt, ephemeral, reviewOnly }) {
      const cwd = options.cwd ?? process.cwd()
      const out = createQueue<SDKMessage>()
      const aborter = new AbortController()
      const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
      let nextId = 1
      let sessionId = ''
      let resumedWithoutHistory = false
      let live = false
      let closed = false
      let finished = false // 입력이 끝나 스스로 프로세스를 닫는 중
      let dead: Error | null = null
      let fatal: Error | null = null // 이 실행을 끝낸 오류. 다 읽은 뒤 던져서 세션을 '오류' 상태로 만든다
      let stderr = ''
      let model: ModelOption | null = null // 에이전트가 모델을 고를 수 있다고 알려 준 경우에만 있다
      let effort: ModelOption | null = null
      const permissions = new AcpPermissions(def.id, gate)
      const defaultEfforts = new Map<string | null, string>()
      const sp = options.systemPrompt
      let intro = !options.resume && typeof sp === 'object' && !Array.isArray(sp) && sp.type === 'preset' ? (sp.append ?? '') : ''
      // 하위 에이전트 세션: 부모 맥락은 새 세션의 첫 글에 보이지 않게 앞에 붙인다
      if (initialPrompt && !options.resume) intro = [intro, initialPrompt].filter(Boolean).join('\n\n')
      const tr = createTranslator((m) => out.push(m), () => live, onContext, onUsage)
      let lastMode = ''
      let settingMode = false
      let modeUnconfirmed = false
      const modeState = () => ({
        permissionMode: permissions.current, permissionChoices: permissions.choices, planMode: permissions.plan,
      })
      const modeChanged = () => {
        if (!live || settingMode) return
        const state = modeState()
        const next = JSON.stringify(state)
        if (next === lastMode) return
        lastMode = next
        out.push({ type: 'system', subtype: 'session_mode', ...state } as unknown as SDKMessage)
      }

      const env = acpEnv(def, options.env as NodeJS.ProcessEnv, compact?.().maxTokens)
      const prepared = launch?.(def, env)
      const args = prepared?.args ?? def.args
      const overlay = onMeter && !ephemeral && options.persistSession !== false && dshOverlay(def)
      let meter: ReturnType<typeof dshStream> | undefined
      // 연결 중에 한 번만 사전을 불러온다. 불러오지 못하면 기존 화면 계측을 유지한다.
      const codexModule = onMeter && def.id === 'codex' ? import('./codex-stream').catch(() => null) : null
      let codex: ReturnType<typeof import('./codex-stream').codexStream> | undefined
      const proc = spawn(def.command, overlay ? [...args, '--patch', overlay] : args, { cwd, env: prepared?.env ?? env, stdio: ['pipe', 'pipe', 'pipe'] })
      proc.stdin.on('error', () => {}) // 죽은 프로세스에 쓰다 난 오류는 exit에서 다룬다
      proc.stderr.on('data', (d) => {
        stderr = (stderr + String(d)).slice(-2000)
      })

      const write = (msg: Json) => {
        if (!dead && !closed) proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
      }
      const request = (method: string, params: Json, liveModeChange = false) =>
        new Promise<unknown>((resolve, reject) => {
          if (dead || closed || finished) return reject(dead ?? new Error('닫힘'))
          const id = nextId++
          // 긴 작업에는 제한을 두지 않는다. 응답하지 않는 연결·설정 요청은 정리한다.
          if (method === 'session/prompt') waiting.set(id, { resolve, reject })
          else {
            const timer = setTimeout(() => {
              waiting.delete(id)
              const err = new Error(`${def.name} 응답 시간 초과 (${method})`)
              reject(err)
              // 대화 중 권한 변경은 SessionManager가 결과와 승인 응답을 받은 뒤 연결을 교체한다.
              if (liveModeChange) return
              // 설정 적용 여부가 불명확해진 프로세스에 새 글을 보내지 않는다.
              die(err)
              proc.kill()
            }, 30_000)
            waiting.set(id, {
              resolve: (value) => { clearTimeout(timer); resolve(value) },
              reject: (err) => { clearTimeout(timer); reject(err) },
            })
          }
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
        err.message = hideLink(err.message)
        dead = err
        fail(err)
        out.end()
        failAll(err)
      }
      proc.on('error', (e: NodeJS.ErrnoException) => die(new Error(e.code === 'ENOENT' ? `명령을 찾을 수 없습니다: ${def.command}\n${def.name}를 설치했는지 확인하세요.` : e.message)))
      proc.on('exit', (code) => die(new Error(`${def.name} 프로세스가 끝났습니다 (code ${code})${stderr.trim() ? `\n${hideLink(stderr.trim()).slice(-500)}` : ''}`)))

      const decide = async (params: Json): Promise<Json> => {
        // 모델 목록만 묻는 임시 실행에는 도구를 쓸 권한이 필요 없다.
        if (options.persistSession === false || ephemeral || (params.sessionId && params.sessionId !== sessionId)) return { outcome: 'cancelled' }
        const asked = isObj(params.toolCall) ? params.toolCall : {}
        const id = typeof asked.toolCallId === 'string' ? asked.toolCallId : `permission:${nextId++}`
        const call = { ...tr.call(id), ...asked }
        const tool = toolOf(call)
        let input = tool.input
        // 검토자는 ACP가 명시적으로 읽기/검색으로 알린 요청만 사용자에게 전달한다.
        if (reviewOnly && call.kind !== 'read' && call.kind !== 'search') return { outcome: 'cancelled' }
        const activeGate = delegated ? gate : permissions.gate
        if (live && activeGate && !reviewOnly && !settingMode && !modeUnconfirmed && call.kind !== 'ask' && !Array.isArray(input.questions)) {
          const verdict = await activeGate({ call, cwd, signal: aborter.signal }).catch((err: unknown) => ({ decision: 'ask' as const, note: `자동 판단 실패: ${err instanceof Error ? err.message : String(err)}` }))
          // 고를 선택지가 없으면(예: '이번 한 번'이 없음) 넓히지 않고 사용자에게 묻는다
          const stale = settingMode || modeUnconfirmed || (!delegated && activeGate !== permissions.gate)
          const optionId = stale || verdict.decision === 'ask' ? undefined : pickOption(params.options, verdict.decision === 'allow')
          const note = stale ? '검토 중 권한 설정이 변경되어 직접 확인이 필요합니다.' : verdict.note
          recordApproval({ agent: def.id, sessionId, dir: cwd, tool: `${tool.name} ${String(call.title ?? '')}`.trim(), decision: optionId === undefined ? 'ask' : verdict.decision, by: 'by' in verdict ? verdict.by : 'rule', note })
          if (optionId !== undefined) {
            tr.note(id, verdict.note)
            return { outcome: 'selected', optionId }
          }
          input = { ...input, 'WWG 검토': note }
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
        if (msg.method === '_wwg/tokens') {
          if (live && !closed && !dead) meter?.update(params)
        } else if (msg.method === 'session/update') {
          if (sessionId && typeof params.sessionId === 'string' && params.sessionId !== sessionId) return
          try {
            if (isObj(params.update) && params.update.sessionUpdate === 'config_option_update' && Array.isArray(params.update.configOptions)) {
              readConfig(params.update, model)
            }
            if (isObj(params.update) && params.update.sessionUpdate === 'current_mode_update' && typeof params.update.currentModeId === 'string') {
              permissions.changed(params.update.currentModeId)
              modeChanged()
            }
            tr.update(params.update)
            if (codex && live && !closed && !dead && isObj(params.update)) {
              const u = params.update
              if (u.sessionUpdate === 'agent_message_chunk') codex.answer(textOf(u.content))
              else if (u.sessionUpdate === 'agent_thought_chunk') codex.pause('reasoning')
              else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
                codex.pause(u.status === 'completed' || u.status === 'failed' ? 'waiting' : 'tool')
              }
            }
          } catch (err) {
            console.error('WWG: ACP 알림 처리 실패', err)
          }
        } else if (msg.id !== undefined && msg.method === 'session/request_permission') {
          codex?.pause('tool')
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

      const readConfig = (result: unknown, fallback: ModelOption | null = null) => {
        model = modelOption(result) ?? fallback
        effort = effortOption(result)
        permissions.read(result)
        modeChanged()
        // shortcut: ACP는 모델별 첫 현재 값을 기본으로 본다, 기본값을 따로 알려 주면 그 값을 쓴다.
        const key = model?.current ?? null
        if (effort?.current && !defaultEfforts.has(key)) defaultEfforts.set(key, effort.current)
      }
      const setAcpMode = async (value: PermissionModeChoice) => {
        if (settingMode) throw new Error('권한 모드를 변경하고 있습니다.')
        settingMode = true
        try {
          await permissions.set(value, (method, params) => request(method, { sessionId, ...params }, live), modeUnconfirmed)
          modeUnconfirmed = false
        } catch (error) {
          modeUnconfirmed = true
          throw error
        } finally {
          settingMode = false
          modeChanged()
        }
      }
      const setEffort = async (level: string | null) => {
        const value = level ?? defaultEfforts.get(model?.current ?? null)
        if (!effort || !value || !effort.choices.some((c) => c.value === value)) throw new Error('잘못된 요청')
        const result = await request('session/set_config_option', { sessionId, configId: effort.id, value })
        effort = effortOption(result) ?? { ...effort, current: value }
      }
      const run = async () => {
        const init = await request('initialize', {
          protocolVersion: 1,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: 'wwg', title: 'WWG', version: WWG_VERSION },
        })
        const caps = isObj(init) && isObj(init.agentCapabilities) ? init.agentCapabilities : {}
        const imageInput = isObj(caps.promptCapabilities) && caps.promptCapabilities.image === true
        if (options.resume) {
          // ACP v1에서 load는 기록을 다시 보내고 resume은 대화 맥락만 복원한다.
          const canResume = isObj(caps.sessionCapabilities) && isObj(caps.sessionCapabilities.resume)
          if (caps.loadSession !== true && !canResume) throw new Error(`${def.name}는 지난 세션 이어 하기를 지원하지 않습니다.`)
          resumedWithoutHistory = caps.loadSession !== true
          const method = resumedWithoutHistory ? 'session/resume' : 'session/load'
          readConfig(await request(method, { sessionId: options.resume, cwd, mcpServers: [] }))
          sessionId = options.resume
          tr.flush()
        } else {
          const created = await request('session/new', { cwd, mcpServers: [] })
          if (!isObj(created) || typeof created.sessionId !== 'string') throw new Error(`${def.name}가 세션을 만들지 못했습니다.`)
          sessionId = created.sessionId
          readConfig(created)
        }
        if (acpEffort && effort?.choices.some((c) => c.value === acpEffort)) await setEffort(acpEffort)
        // 재연결 시 첫 프롬프트보다 먼저 적용한다. 다른 대화의 풀 액세스는 상속하지 않는다.
        const limited = reviewOnly || ephemeral || options.persistSession === false
        if (limited && permissions.choices.includes('readOnly')) await setAcpMode('readOnly')
        else if (!limited && acpMode) await setAcpMode(acpMode)
        else if (permissions.current === 'fullAccess') await setAcpMode(permissions.choices.includes('default') ? 'default' : 'readOnly')
        else if (options.permissionMode === 'plan' && permissions.plan) await setAcpMode('plan')
        live = true
        lastMode = JSON.stringify(modeState())
        out.push({ type: 'system', subtype: 'init', session_id: sessionId, resumedWithoutHistory, supportsReplay: caps.loadSession === true, imageInput, model: model?.current ?? null, ...modeState() } as unknown as SDKMessage)
        out.push(state('idle'))
        let floor: number | null = null
        let lastTurn = Date.now()
        for await (const user of prompt) {
          const content = user.message.content
          const blocks = Array.isArray(content) ? content : []
          const text = typeof content === 'string' ? content : blocks.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n')
          const pictures = blocks.flatMap(b => b.type === 'image' && b.source.type === 'base64'
            ? [{ type: 'image', data: b.source.data, mimeType: b.source.media_type }] : [])
          if (!ephemeral) {
            try {
              index.touch({ ...(delegated || child ? { subagent: true } : {}), agent: def.id, sessionId, dir: cwd, title: withoutLibrary(text).trim().slice(0, 60) || (pictures.length ? '이미지' : ''), lastModified: Date.now() })
            } catch (err) {
              console.error('WWG: 세션 목록 저장 실패', err) // 목록에 안 보일 뿐 대화는 계속한다
            }
          }
          out.push(state('running'))
          try {
            if (pictures.length && !imageInput) throw new Error('이미지 첨부 방식을 확인하지 못했습니다. 다시 보내세요.')
            // ACP는 실제로 compact 명령과 사용량을 보낸 세션에만 요청한다.
            // 명령을 따로 보내야 사용자 글이나 스킬 안내가 명령에 섞이지 않는다.
            const before = compact && tr.canCompact() ? await tr.getContextUsage().catch(() => null) : null
            if (before && floor !== null && before.totalTokens < floor) floor = null
            if (compact && before && text.trim() !== '/compact' && compactReason(compact(), {
              tokens: before.totalTokens, idleMs: Date.now() - lastTurn, floor,
            })) {
              floor = before.totalTokens
              out.push({ type: 'system', subtype: 'status', status: 'compacting' } as unknown as SDKMessage)
              const reply = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/compact' }] })
              tr.flush()
              if (isObj(reply) && reply.stopReason === 'cancelled') throw new Error('압축을 취소했습니다.')
              const after = await tr.getContextUsage()
              if (after.totalTokens < before.totalTokens) {
                floor = after.totalTokens
                out.push({ type: 'system', subtype: 'compact_boundary', compact_metadata: {
                  pre_tokens: before.totalTokens, post_tokens: floor,
                } } as unknown as SDKMessage)
              } else out.push({ type: 'system', subtype: 'status', status: null } as unknown as SDKMessage)
            }
            const sent = withLibrary(intro, text)
            intro = '' // 한 번만 붙인다. 실패해도 에이전트가 이미 받았을 수 있다
            const payload = [...(sent ? [{ type: 'text', text: sent }] : []), ...pictures]
            tr.resetUsage()
            if (onMeter && def.id === 'deepseek') meter = dshStream(sessionId, onMeter)
            if (onMeter && codexModule) codex = (await codexModule)?.codexStream(sessionId, onMeter)
            let response: unknown
            try {
              response = await request('session/prompt', { sessionId, prompt: payload })
            } finally {
              meter?.finish()
              meter = undefined
              codex?.finish(isObj(response) && response.stopReason !== 'cancelled' ? promptTokens(response.usage) : null)
              codex = undefined
            }
            lastTurn = Date.now()
            if (isObj(response) && response.stopReason === 'cancelled') {
              tr.flush()
              out.push(errorResult('작업을 중단했습니다.'))
            } else tr.result(response, model?.current ?? def.id)
          } catch (err) {
            tr.flush()
            out.push({ type: 'system', subtype: 'status', status: null } as unknown as SDKMessage)
            out.push(errorResult(hideLink(err instanceof Error ? err.message : String(err))))
          }
          out.push(state('idle'))
        }
      }
      void run()
        .catch((err) => {
          // 프로세스가 죽어서 난 오류면 die가 이미 알렸다
          if (!dead) fail(new Error(hideLink(`${err instanceof Error ? err.message : String(err)}\n터미널에서 \`${def.login ?? def.command}\`를 실행해 로그인과 설정을 확인하세요.`)))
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
        // 모델은 에이전트가 고를 수 있다고 알려 준 경우(OpenCode 등)에만 바꾼다. 권한은 세션에서 제공한 모드와 WWG의 승인 규칙을 쓴다
        supportedModels: async () => model?.choices ?? [],
        setModel: async (value?: string) => {
          if (!model || !value) throw new Error(`${def.name}의 모델은 그 에이전트의 설정에서 바꿉니다`)
          const before = tr.currentContext()
          const changing = model.current !== value
          const result = model.legacy
            ? await request('session/set_model', { sessionId, modelId:value })
            : await request('session/set_config_option', { sessionId, configId: model.id, value })
          if (changing && before === tr.currentContext()) tr.clearContext()
          readConfig(result, { ...model, current: value })
        },
        acpEffort: () => effort,
        setEffort,
        setAcpMode,
        setPermissionMode: async (value?: string) => {
          if (!isMode(value)) throw new Error('잘못된 권한 모드입니다.')
          await setAcpMode(value)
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
