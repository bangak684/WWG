import type { CoralLaunch } from './coral'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { isDeepStrictEqual } from 'node:util'
import { interruption } from './turn-end'
import { redactDiagnostic } from './redact'
import { TEAM_NAME, teamCall } from './team-call'
import { catalogMatch } from '../shared/agent-catalog'
import { codexHome, importCodexSession } from './codex-home'
import { codexLaunch, pathDirs } from './cli-paths'
import { codexExecutable, findExecutable } from './paths'
import { WWG_VERSION } from '../shared/version'
import { promptTokens, type TurnTokens } from '../shared/turn-tokens'
import { compactReason } from '../shared/compaction'
import { validCliLabel as identifier } from '../shared/cli'
import { cliCause, cliHttpStatus } from '../shared/diagnostics'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type { AgentDef, SessionIndex } from './agents'
import { autoGate, recordApproval, type Gate } from './approval'
import { createQueue } from './queue'
import type { AgentRun, Sdk } from './sessions'
import { pictureOf } from '../shared/pictures'
import { outputPictures, toolPicturePath, toolPictures } from '../shared/toolPictures'
import { toolPictureContext } from './acp-pictures'
import { resourceLink } from '../shared/links'
import { isEffort, isMode } from './validate'
import { AcpPermissions } from './acp-modes'
import { dshOverlay, dshStream, isDshAcp } from './dsh-stream'
import type { PermissionModeChoice } from '../shared/types'

// ACP(Agent Client Protocol) 에이전트를 Claude SDK와 같은 모양으로 보이게 한다.
// 세션 관리와 화면은 Claude SDK 메시지 모양만 알고, 여기서 ACP의 JSON-RPC(한 줄에 하나)를 그 모양으로 바꾼다.

type Json = Record<string, unknown>

// 라이브러리 요약은 새 세션의 첫 글 앞에 이 표시로 감싸 붙인다. ACP에는 시스템 프롬프트가 없다.
// 지난 기록을 다시 받을 때는 떼어 내고 보여 준다
const LIB_OPEN = '<wwg-library>'
const LIB_CLOSE = '</wwg-library>'
// 도구 설명과 사용자 본문을 구분한다. 빈 줄 두 개를 쓰는 기존 메시지는 그대로 복원한다.
const REQUEST_SEPARATOR = '\n사용자 요청\n'
const hideLink = (s: string) => redactDiagnostic(s).replace(/\/mcp\/[0-9a-f]{64}/g, '/mcp/[hidden]')
export function withLibrary(intro: string, text: string, separateRequest = false): string {
  if (!intro) return text
  const safe = intro.replaceAll(LIB_OPEN, '〈wwg-library〉').replaceAll(LIB_CLOSE, '〈/wwg-library〉')
  return `${LIB_OPEN}\n${safe}\n${LIB_CLOSE}${separateRequest ? REQUEST_SEPARATOR : '\n\n'}${text}`
}
// CLI 첫 글에는 라이브러리와 현재 차례의 지시가 연달아 붙을 수 있다.
// 사용자 본문 안의 예문과 코드의 들여쓰기는 그대로 둔다.
export function withoutLibrary(text: string): string {
  const end = '\n' + LIB_CLOSE
  while (text.startsWith(LIB_OPEN + '\n')) {
    const at = text.indexOf(end, LIB_OPEN.length)
    if (at < 0) break
    const next = at + end.length
    if (next === text.length) return ''
    const separator = text.startsWith(REQUEST_SEPARATOR,next) ? REQUEST_SEPARATOR : '\n\n'
    if (!text.startsWith(separator, next)) break
    text = text.slice(next + separator.length)
  }
  return text
}
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
// Codex ACP는 프로세스별 설정을 받는다. 사용자 전역 설정과 다른 CLI 환경은 수정하지 않는다.
export function acpEnv(def: AgentDef, env: NodeJS.ProcessEnv, threshold?: number | null, reviewOnly = false): NodeJS.ProcessEnv {
  // DSH의 파일 도구는 프로젝트 안에서 별도 승인 없이 쓸 수 있다. 검토 프로세스 자체를 읽기 전용으로 시작한다.
  if (reviewOnly && isDshAcp(def)) return { ...env, DSH_PERMISSION_MODE:'read-only' }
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
// codex-acp 2.15가 독립 공지 대신 보내는 모델 경고 한 조각이다.
// 일반 답변에 섞인 설명은 임의로 제거하지 않는다.
const metadataWarning = /^Warning: Model metadata for `[^`\r\n]{1,180}` not found\. Defaulting to fallback metadata; this can degrade performance and cause issues\.\s*$/
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

// ACP의 도구 종류를 화면이 아는 도구 이름으로 바꾼다. 작업 기록 요약의 편집/명령/읽기/검색 분류가 그대로 맞는다
const KIND_NAME: Record<string, string> = { read: 'Read', edit: 'Edit', delete: 'Edit', move: 'Edit', search: 'Grep', execute: 'Bash', fetch: 'WebFetch' }

export function toolOf(call: Json): { name: string; input: Record<string, unknown> } {
  if (isObj(call.rawInput) && teamCall(call.rawInput) && isObj(call.rawInput.arguments))
    return { name: TEAM_NAME, input: call.rawInput.arguments }
  const title = typeof call.title === 'string' ? call.title : ''
  return { name: KIND_NAME[String(call.kind)] ?? '도구', input: isObj(call.rawInput) ? call.rawInput : title ? { description: title } : {} }
}

// ACP 규격의 오류 번호 -32000은 로그인이 필요하다는 뜻이다(Antigravity는 'Authentication required'로 답한다)
export const AUTH_REQUIRED = -32000
export function errorText(error: Json): string {
  const message = typeof error.message === 'string' && error.message.trim() ? hideLink(error.message) : '에이전트 오류'
  const status = cliHttpStatus(error)
  if (status) return message.startsWith('HTTP ' + status) ? message : `HTTP ${status} · ${message}`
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
export function pickOption(options: unknown, allow: boolean): string | undefined {
  const list = Array.isArray(options) ? options.filter(isObj) : []
  const id = list.find((o) => o.kind === (allow ? 'allow_once' : 'reject_once'))?.optionId
  // 같은 ID를 '항상'과 '한 번'에 함께 쓰는 응답은 의도를 보장할 수 없다.
  return identifier(id) && list.filter(o => o.optionId === id).length === 1 ? id : undefined
}

// session/update 알림을 받아 Claude SDK 메시지 모양으로 내보낸다. live가 아닐 때(지난 기록을 다시 받는 중)는 글자 단위 조각을 내보내지 않는다
export function createTranslator(emit: (msg: SDKMessage) => void, live: () => boolean, onContext?: (usage: import('../shared/context-window').ContextSample) => void, onUsage?: (sample: TurnTokens, interim?: boolean) => void) {
  let text = '' // 아직 내보내지 않은 응답 글
  let messageId: string | undefined
  let userText = '' // 지난 기록의 사용자 글
  let userImages: Json[] = []
  let plans = 0
  let supportsCompact = false
  let interim: { raw: Json; sample: TurnTokens } | undefined
  // 한 차례 안에서 이미 보고된 수량 뒤의 빈 알림만 무시한다. 다음 차례의 0은 정상값이다.
  const measured = (t: TurnTokens) => !!(t.inputTokens || t.outputTokens || t.totalTokens || t.cachedTokens)
  const usageSample = (raw: unknown) => {
    const sample = promptTokens(raw)
    return sample && !measured(sample) && interim && measured(interim.sample) ? null : sample
  }
  // 실시간 계측기와 결과 기록이 같은 수치를 사용한다. 총량만 받으면 앞서 받은 세부값과 대조한다.
  const finalUsage = (response: unknown) => {
    const final = isObj(response) && isObj(response.usage) ? response.usage : undefined
    const report = usageSample(final)
    const partial = interim?.sample
    const details = report && report.inputTokens === null && report.outputTokens === null &&
      partial?.inputTokens != null && partial.outputTokens !== null && partial.totalTokens === report.totalTokens
    return { report:details ? partial : report, usage:(report && !details ? final : interim?.raw) ?? {} }
  }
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
    messageId = undefined
  }
  // ACP messageId가 바뀌면 같은 화자의 연속 메시지도 구분한다.
  const messagePart = (id: unknown) => {
    if (typeof id !== 'string' || !id) return
    if (messageId && id !== messageId) flush()
    messageId = id
  }
  const toolUse = (id: string, name: string, input: unknown) => out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } })

  return {
    flush,
    resetUsage: () => { interim = undefined },
    reportedUsage: (response: unknown) => finalUsage(response).report,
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
      const { report, usage } = finalUsage(response)
      interim = undefined
      const { inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens } = usage
      if (report) onUsage?.(report)
      if ([inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens].some(isCount)) {
        const prev = models.get(model)
        const next = {
          inputTokens: (prev?.inputTokens ?? 0) + (isCount(inputTokens) ? inputTokens : 0),
          outputTokens: (prev?.outputTokens ?? 0) + (isCount(outputTokens) ? outputTokens : 0),
          cacheReadInputTokens: (prev?.cacheReadInputTokens ?? 0) + (isCount(cachedReadTokens) ? cachedReadTokens : 0),
          cacheCreationInputTokens: (prev?.cacheCreationInputTokens ?? 0) + (isCount(cachedWriteTokens) ? cachedWriteTokens : 0),
        }
        if (isCount(next.inputTokens + next.outputTokens + next.cacheReadInputTokens + next.cacheCreationInputTokens)) models.set(model, next)
      }
      const reason = isObj(response) ? response.stopReason : undefined
      const error = reason === 'end_turn' ? undefined : interruption(reason) ?? 'CLI가 작업의 정상 종료를 확인하지 않았습니다.'
      out({
        type: 'result', ...(error ? { subtype:'error_during_execution', is_error:true, errors:[error] } :
          { subtype:'success', is_error:false, result:'' }),
        ...(costUsd !== undefined && { total_cost_usd: costUsd }),
        ...(models.size && { modelUsage: Object.fromEntries(models) }),
      })
    },
    call: (id: string): Json => calls.get(id) ?? {},
    note: (id: string, text: string): void => void notes.set(id, text),
    update(u: unknown): void {
      if (!isObj(u)) return
      switch (u.sessionUpdate) {
        case 'notice': {
          if (typeof u.title !== 'string' || !u.title.trim()) return
          const text = hideLink([u.title, typeof u.description === 'string' ? u.description : ''].filter(Boolean).join(' · ')).slice(0, 2048)
          out({ type:'system', subtype:'acp_notice', text, severity:u.severity })
          return
        }
        case 'available_commands_update':
          supportsCompact = Array.isArray(u.availableCommands) && u.availableCommands.some((c) =>
            isObj(c) && (c.name === 'compact' || c.name === '/compact'))
          break
        case 'usage_update': {
          const { used, size, cost } = u
          const raw = u.turnUsage ?? u.usage
          const sample = live() && usageSample(raw)
          if (sample && isObj(raw)) {
            interim = { raw, sample }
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
          messagePart(u.messageId)
          text += piece
          if (live()) out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: piece } } })
          return
        }
        case 'user_message_chunk':
          // 실시간으로 보낸 글은 화면이 이미 보여 준다. 에이전트가 되울려 보내도 지난 기록을 다시 받을 때만 항목으로 만든다
          if (live()) return
          if (text) flush()
          messagePart(u.messageId)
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
          const pictureContext = u.status === 'completed' ? toolPictureContext(call, caption || rawText) : undefined
          const refBlock = (ref: string) => /^(?:data:|https?:\/\/)/i.test(ref)
            ? { type: 'image', source: { type: 'url', url: ref } }
            : { type: 'resource_link', uri: ref }
          const hasAttachments = files.length > 0
          if (u.status === 'completed' && !files.some(file => pictureOf(file))) {
            // 성공 문구가 원본 응답을 가리는 경우에만 글 속 그림을 별도로 찾는다.
            // 실제 로그에 남을 글은 toOps에서 처리한다.
            const paths = typeof raw === 'string'
              ? caption && caption !== raw ? toolPictures(raw, true, pictureContext).refs : []
              : outputPictures(raw, pictureContext)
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
          out({ type: 'user', ...(pictureContext && { pictureContext }),
            message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: u.toolCallId, content, is_error: u.status === 'failed' }] } })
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

function malformedModels(): never {
  throw new Error('CLI의 모델 목록 응답을 확인할 수 없습니다.')
}

// 대화 중에는 읽을 수 있는 선택지를 유지한다. 연결 확인은 손상된 일부 항목을
// 숨긴 뒤 빈 목록이나 불완전한 목록을 정상 응답으로 기록하면 안 된다.
function optionObjects(value: unknown, strict: boolean): Json[] {
  if (!Array.isArray(value)) return strict ? malformedModels() : []
  const items = value.filter(isObj)
  if (strict && items.length !== value.length) malformedModels()
  return items
}

function choice(entry: Json, key: 'value' | 'modelId', strict: boolean, provider = '') {
  const value = entry[key]
  if (strict && entry.description != null && typeof entry.description !== 'string') malformedModels()
  if (!identifier(value) || (entry.name !== undefined && !identifier(entry.name))) {
    if (strict) malformedModels()
    return []
  }
  const name = entry.name ?? value
  const displayName = provider && !name.startsWith(provider) ? `${provider} · ${name}` : name
  return [{ value, displayName, description: typeof entry.description === 'string' ? entry.description : '' }]
}

// 같은 표시 이름은 공급자마다 가능하지만 같은 선택 값으로 두 항목을 지정할 수 없다.
function uniqueChoices(choices: ModelOption['choices'], strict: boolean) {
  const seen = new Set<string>()
  return choices.filter(({ value }) => {
    if (seen.has(value)) return strict ? malformedModels() : false
    seen.add(value)
    return true
  })
}

function selectOption(result: unknown, category: 'model' | 'thought_level', strict = false): ModelOption | null {
  const list = isObj(result) && result.configOptions != null ? optionObjects(result.configOptions, strict) : []
  if (strict && (new Set(list.map(o => o.id)).size !== list.length || list.some(o => !identifier(o.id) ||
      !identifier(o.type) || (o.category != null && !identifier(o.category))))) malformedModels()
  const aliases = category === 'model' ? ['model','model_id'] : ['thought_level','reasoning_effort','thinking_level']
  const matches = list.filter(o => o.category === category || (o.category == null && typeof o.id === 'string' && aliases.includes(o.id)))
  const selects = matches.filter(o => o.type === 'select' && identifier(o.id))
  if (strict && selects.length !== matches.length) malformedModels()
  const opt = selects.find(o => o.category === category) ?? selects[0]
  if (!opt) return null
  // 같은 범주에 보조 모델 선택지가 있어도 손상된 목록을 연결 성공으로 기록하지 않는다.
  if (strict) for (const other of selects) if (other !== opt) readSelect(other, category, true)
  return readSelect(opt, category, strict)
}

function readSelect(opt: Json, category: 'model' | 'thought_level', strict: boolean): ModelOption {
  if (strict && ((opt.currentValue != null && !identifier(opt.currentValue)) ||
      (opt.name != null && !identifier(opt.name)))) malformedModels()
  // dsh는 같은 모델을 여러 공급자에서 제공한다. ACP 선택 값은 그대로 두고 표시 이름만 구분한다.
  const choices: ModelOption['choices'] = []
  for (const group of optionObjects(opt.options, strict)) {
    if (strict && group.options !== undefined && (group.value !== undefined ||
        (group.group !== undefined && !identifier(group.group)) ||
        (group.name !== undefined && !identifier(group.name)))) malformedModels()
    const provider = category !== 'model' || !Array.isArray(group.options) ? ''
      : group.group === 'deepseek-official' ? 'DeepSeek 공식'
        : group.group === 'opencode-go' ? 'OpenCode Go' : group.group === 'wwg-coralbricks' ? 'CoralBricks' : ''
    const entries = group.options === undefined ? [group] : optionObjects(group.options, strict)
    for (const entry of entries) choices.push(...choice(entry, 'value', strict, provider))
  }
  return {
    id: opt.id as string,
    current: identifier(opt.currentValue) ? opt.currentValue : null,
    choices:uniqueChoices(choices, strict),
  }
}

export function modelOption(result: unknown, strict = false): ModelOption | null {
  const modern = selectOption(result,'model',strict)
  if (!strict && modern?.choices.length) return modern
  // 일부 이전 ACP 구현은 models만 제공한다. 이때만 구형 모델 전환 방식을 사용한다.
  if (!isObj(result) || result.models == null) return modern
  const legacy = result.models
  if (!isObj(legacy)) return strict ? malformedModels() : modern
  if (strict && legacy.currentModelId != null && !identifier(legacy.currentModelId)) malformedModels()
  const choices = uniqueChoices(optionObjects(legacy.availableModels, strict).flatMap(m => choice(m, 'modelId', strict)), strict)
  if (modern?.choices.length || !choices.length) return modern
  return { id:'model', legacy:true, current:identifier(legacy.currentModelId) ? legacy.currentModelId : null, choices }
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

// 실행을 생략해도 spawn의 ENOENT와 같은 경로로 세션에 오류를 한 번 전달한다.
function unavailable(message: string): AgentRun {
  const reject = async (): Promise<never> => { throw new Error(message) }
  let closed = false
  return {
    async *[Symbol.asyncIterator]() {
      // 세션을 연 직후 같은 작업에서 보낸 첫 질문까지 대화에 남긴다.
      await new Promise<void>(resolve => setImmediate(resolve))
      if (!closed) throw new Error(message)
    },
    supportedModels:reject, getContextUsage:reject, setModel:reject, setPermissionMode:reject,
    interrupt:async () => {}, close() { closed = true },
  }
}

// gate가 있으면 권한 요청을 먼저 gate에 묻는다. 'ask'일 때만 사용자 카드(canUseTool)로 넘긴다.
// approval이 'auto'인 에이전트는 따로 주지 않아도 autoGate를 쓴다
export function acpSdk(def: AgentDef, index: SessionIndex, gate: Gate | undefined = def.approval === 'auto' ? autoGate : undefined, delegated = false, launch?: CoralLaunch): Sdk {
  return {
    listSessions: async ({ dir }) => index.list(def.id, dir).map((s) => ({ sessionId: s.sessionId, summary: s.title, lastModified: s.lastModified, ...(s.subagent === true ? { subagent: true } : {}) })),
    renameSession: async (sessionId, title) => index.rename(def.id, sessionId, title),
    deleteSession: async (sessionId) => index.remove(def.id, sessionId),
    // 대화 본문은 에이전트가 session/load로 다시 보내 준다.
    getSessionMessages: async () => [],
    query({ prompt, options, acpEffort, acpMode, delegated: child, compact, onContext, onUsage, onMeter, onSignal, teamBridge, initialPrompt, ephemeral, reviewOnly }) {
      const cwd = options.cwd ?? process.cwd()
      const out = createQueue<SDKMessage>()
      let aborter = new AbortController()
      let activePrompt: number | undefined
      const approvals = new Map<string | number, { params:Json; cancel:AbortController }>()
      const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
      let nextId = 1
      let sessionId = ''
      let resumedWithoutHistory = false
      let live = false
      let canceledDuringInit = false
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

      const env = acpEnv(def, options.env ?? process.env, compact?.().maxTokens,reviewOnly)
      const prepared = launch?.(def, env)
      const launchEnv = prepared?.env ?? env
      const file = findExecutable(def.command, pathDirs(launchEnv.PATH))
      if (!file) return unavailable(`명령을 찾을 수 없습니다: ${def.command}\n${def.name}를 설치했는지 확인하세요.`)
      if (file.muse === null) return unavailable('Muse 런처가 사용할 본체와 버전을 확인할 수 없습니다.')
      const args = prepared?.args ?? def.args
      const kind = codexLaunch(def, file, args)
      const codex = kind ? codexHome(index.dataDir, kind === 'adapter'
        ? { ...launchEnv, CODEX_PATH:codexExecutable(launchEnv) } : launchEnv) : undefined
      const overlay = onMeter && !ephemeral && options.persistSession !== false && dshOverlay(def)
      let meter: ReturnType<typeof dshStream> | undefined
      // 연결 중에 한 번만 사전을 불러온다. 불러오지 못하면 기존 화면 계측을 유지한다.
      const textModule = onMeter && !ephemeral && def.id !== 'deepseek' ? import('./codex-stream').catch(() => null) : null
      let textMeter: ReturnType<typeof import('./codex-stream').textStream> | undefined
      const proc = spawn(file.launch, overlay ? [...args, '--patch', overlay] : args, { cwd, env: codex?.env ?? launchEnv, stdio: ['pipe', 'pipe', 'pipe'] })
      let teamServer: Awaited<ReturnType<typeof import('./team-http').startTeamHttp>> | undefined
      let startingUpdates = 0
      let terminating = false
      // SIGTERM을 무시하는 어댑터가 앱 종료나 재연결 뒤에도 남지 않게 한다.
      const terminate = () => {
        teamServer?.close()
        if (terminating || !proc.pid || proc.exitCode !== null || proc.signalCode !== null) return
        terminating = true
        proc.stdin.end()
        proc.kill()
        const timer = setTimeout(() => {
          if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
        }, 2000)
        timer.unref()
        proc.once('exit', () => clearTimeout(timer))
      }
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
          if (method === 'session/prompt') {
            activePrompt = id
            waiting.set(id, { resolve, reject })
          } else {
            const timer = setTimeout(() => {
              waiting.delete(id)
              const err = new Error(`${def.name} 응답 시간 초과 (${method})`)
              reject(err)
              // 대화 중 권한 변경은 SessionManager가 결과와 승인 응답을 받은 뒤 연결을 교체한다.
              if (liveModeChange) return
              // 설정 적용 여부가 불명확해진 프로세스에 새 글을 보내지 않는다.
              die(err)
              terminate()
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
        teamServer?.close()
        aborter.abort()
        fail(err)
        out.end()
        failAll(err)
      }
      proc.on('error', (e: NodeJS.ErrnoException) => die(new Error(e.code === 'ENOENT' ? `명령을 찾을 수 없습니다: ${def.command}\n${def.name}를 설치했는지 확인하세요.` : e.message)))
      // exit 때 표준 출력에 마지막 답변이 남아 있을 수 있다. 파이프를 물려받은 하위 프로세스가
      // 계속 열어 놓더라도 연결 종료가 무한히 늦어지지 않도록 한다.
      const exited = (code: number | null) => die(new Error(`${def.name} 프로세스가 끝났습니다 (code ${code})${stderr.trim() ? `\n${hideLink(stderr.trim()).slice(-500)}` : ''}`))
      let drainTimeout: ReturnType<typeof setTimeout> | undefined
      proc.once('exit', code => {
        if (closed || finished) return
        drainTimeout = setTimeout(() => exited(code), 500)
        drainTimeout.unref()
      })
      proc.once('close', code => {
        clearTimeout(drainTimeout)
        if (!closed && !finished) exited(code)
      })

      const decide = async (params: Json, signal: AbortSignal): Promise<Json> => {
        // 모델 목록만 묻는 임시 실행에는 도구를 쓸 권한이 필요 없다.
        if (!live || signal.aborted || options.persistSession === false || ephemeral || params.sessionId !== sessionId) return { outcome: 'cancelled' }
        textMeter?.pause('tool')
        const asked = isObj(params.toolCall) ? params.toolCall : {}
        const id = typeof asked.toolCallId === 'string' ? asked.toolCallId : `permission:${nextId++}`
        const call = { ...tr.call(id), ...asked }
        const tool = toolOf(call)
        let input = tool.input
        // 검토자는 ACP가 명시적으로 읽기/검색으로 알린 요청만 사용자에게 전달한다.
        if (reviewOnly && call.kind !== 'read' && call.kind !== 'search') return { outcome: 'cancelled' }
        // 이 연결의 임시 서버에 배정안을 제출하는 권한만 한 번 받는다. 파일/명령은 기존 승인 절차를 따른다.
        if (teamServer && teamBridge && tool.name === TEAM_NAME && isObj(call.rawInput) &&
            call.rawInput.server === teamServer.config.name) {
          const allow = live && !settingMode && !modeUnconfirmed && call.kind === 'execute' &&
            Object.keys(call.rawInput).every(k => ['server','tool','arguments'].includes(k)) && teamBridge.accepts(input)
          const optionId = pickOption(params.options, allow)
          return optionId === undefined ? { outcome:'cancelled' } : { outcome:'selected', optionId }
        }
        const activeGate = delegated ? gate : permissions.gate
        if (live && activeGate && !reviewOnly && !settingMode && !modeUnconfirmed && call.kind !== 'ask' && !Array.isArray(input.questions)) {
          const verdict = await activeGate({ call, cwd, signal }).catch((err: unknown) => ({ decision: 'ask' as const, note: `자동 판단 실패: ${err instanceof Error ? err.message : String(err)}` }))
          if (signal.aborted) return { outcome: 'cancelled' }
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
        const answer = options.canUseTool ? await options.canUseTool(tool.name, input, { signal, toolUseID: id } as never) : { behavior: 'deny' }
        if (signal.aborted) return { outcome: 'cancelled' }
        const optionId = pickOption(params.options, answer?.behavior === 'allow')
        return optionId === undefined ? { outcome: 'cancelled' } : { outcome: 'selected', optionId }
      }

      const probe = options.persistSession === false && !ephemeral
      const early: Json[] = []
      let earlySize = 0
      const updateSession = (params: Json) => {
        try {
          if (isObj(params.update) && params.update.sessionUpdate === 'config_option_update' && (probe || Array.isArray(params.update.configOptions))) {
            if (probe && !Array.isArray(params.update.configOptions)) malformedModels()
            readConfig(params.update, model)
          }
          if (isObj(params.update) && params.update.sessionUpdate === 'current_mode_update' && typeof params.update.currentModeId === 'string') {
            permissions.changed(params.update.currentModeId)
            modeChanged()
          }
          if (def.id === 'codex' && isObj(params.update) && params.update.sessionUpdate === 'agent_message_chunk') {
            const text = textOf(params.update.content)
            if (text.startsWith('Warning: Model metadata') && metadataWarning.test(text)) {
              tr.update({ sessionUpdate:'notice', title:text.trim(), severity:'warning' })
              return
            }
          }
          tr.update(params.update)
          if (live && !closed && !dead && isObj(params.update)) {
            const u = params.update
            if (u.sessionUpdate === 'agent_message_chunk') textMeter?.answer(textOf(u.content))
            else if (u.sessionUpdate === 'agent_thought_chunk') {
              onSignal?.('reasoning')
              textMeter?.pause('reasoning')
            } else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
              const phase = u.status === 'completed' || u.status === 'failed' ? 'waiting' : 'tool'
              onSignal?.(phase)
              textMeter?.pause(phase)
            } else if (u.sessionUpdate === 'usage_update') onSignal?.()
          }
        } catch (err) {
          if (probe) throw err
          console.error('WWG: ACP 알림 처리 실패')
        }
      }

      // 관리 화면의 일회성 확인에는 대화 기록이나 이미지가 없다. 개행을 보내지 않는
      // CLI도 readline이 계속 메모리에 쌓기 전에 확인을 종료한다.
      if (probe) {
        let bytes = 0
        proc.stdout.on('data', (chunk: Buffer) => {
          bytes += chunk.length
          if (bytes <= 8 * 1024 * 1024 || dead || closed) return
          die(new Error('CLI의 연결 확인 응답이 너무 큽니다.'))
          proc.stdout.destroy()
          terminate()
        })
      }
      createInterface({ input: proc.stdout }).on('line', (line) => {
        if (closed || dead || finished) return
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
          if (msg.id === activePrompt) {
            // 같은 표준 출력 묶음의 다음 행도 이미 종료된 작업의 권한을 받을 수 없다.
            activePrompt = undefined
            for (const { cancel } of approvals.values()) cancel.abort()
            approvals.clear()
            if (isObj(msg.result) && 'sessionId' in msg.result && msg.result.sessionId !== sessionId) {
              w.reject(new Error('CLI 응답의 세션 ID가 현재 대화와 다릅니다.'))
              return
            }
          }
          if ((msg.jsonrpc !== undefined && msg.jsonrpc !== '2.0') ||
              (msg.error != null && (!isObj(msg.error) || msg.result != null)) ||
              (msg.error == null && !Object.hasOwn(msg, 'result'))) {
            w.reject(new Error('CLI의 JSON-RPC 응답을 확인할 수 없습니다.'))
          } else if (isObj(msg.error)) w.reject(new Error(errorText(msg.error)))
          else w.resolve(msg.result)
          return
        }
        const params = isObj(msg.params) ? msg.params : {}
        if (msg.method === '_wwg/tokens') {
          if (live && !closed && !dead) meter?.update(params)
        } else if (msg.method === 'session/update') {
          const expected = sessionId || options.resume
          if (expected && 'sessionId' in params && params.sessionId !== expected) return
          if (!live && !identifier(params.sessionId)) return
          if (!live) startingUpdates++
          if (!expected) {
            // session/new 응답과 같은 청크에서 먼저 온 알림은 세션 ID를 확인한 후에만 적용한다.
            earlySize += line.length
            if (early.length >= 1024 || earlySize > 8 * 1024 * 1024) {
              die(new Error('세션 생성 전에 받은 알림이 너무 많습니다.'))
              terminate()
              return
            }
            early.push(params)
          } else {
            try { updateSession(params) }
            catch { die(new Error('CLI의 모델 목록 응답을 확인할 수 없습니다.')); terminate() }
          }
        } else if (msg.id !== undefined && msg.method === 'session/request_permission') {
          const id = msg.id
          const cancelled = { outcome:'cancelled' }
          if (activePrompt === undefined || (typeof id !== 'string' && (typeof id !== 'number' || !Number.isSafeInteger(id)))) {
            write({ id, result:{ outcome:cancelled } })
            return
          }
          // 동일한 미결 요청은 한 번만 묻고 한 번만 답한다. 내용까지 바뀐 ID는 어느 쪽도 승인하지 않는다.
          const pending = approvals.get(id)
          if (pending) {
            if (!isDeepStrictEqual(pending.params, params)) pending.cancel.abort()
            return
          }
          const cancel = new AbortController()
          approvals.set(id, { params, cancel })
          const signal = AbortSignal.any([aborter.signal, cancel.signal])
          const respond = (outcome:Json) => {
            if (approvals.get(id)?.cancel !== cancel) return
            approvals.delete(id)
            write({ id, result:{ outcome:signal.aborted ? cancelled : outcome } })
          }
          void decide(params, signal).then(respond, () => respond(cancelled))
        } else if (msg.id !== undefined) {
          // 파일·터미널 대행은 맡지 않는다고 알렸다. 그래도 오면 없는 메서드라고 답한다
          write({ id: msg.id, error: { code: -32601, message: 'Method not found' } })
        }
      })

      const readConfig = (result: unknown, fallback: ModelOption | null = null, fallbackEffort: ModelOption | null = null) => {
        model = modelOption(result, probe) ?? fallback
        effort = effortOption(result) ?? fallbackEffort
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
      // session/set_config_option은 새 설정 목록을 돌려준다. 요청한 값을 복사해 성공을 추정하지 않는다.
      const confirmConfig = (result:unknown, category:'model' | 'thought_level', id:string, value:string) => {
        const selected = selectOption(result, category, true)
        if (!isObj(result) || ('sessionId' in result && result.sessionId !== sessionId) ||
            selected?.id !== id || selected.current !== value || !selected.choices.some(c => c.value === value)) {
          throw new Error(category === 'model' ? 'CLI가 선택한 모델을 적용하지 않았습니다. 모델을 다시 선택하세요.'
            : 'CLI가 선택한 추론 강도를 적용하지 않았습니다.')
        }
      }
      const setEffort = async (level: string | null) => {
        const value = level ?? defaultEfforts.get(model?.current ?? null)
        if (!effort || !value || !effort.choices.some((c) => c.value === value)) throw new Error('잘못된 요청')
        const configId = effort.id
        const result = await request('session/set_config_option', { sessionId, configId, value })
        confirmConfig(result, 'thought_level', configId, value)
        effort = effortOption(result)
      }
      const setModel = async (value?: string) => {
        if (!model || !value) throw new Error(`${def.name}의 모델은 그 에이전트의 설정에서 바꿉니다`)
        const before = tr.currentContext()
        const changing = model.current !== value
        const previous = model
        const result = previous.legacy
          ? await request('session/set_model', { sessionId, modelId:value })
          : await request('session/set_config_option', { sessionId, configId: previous.id, value })
        if (!previous.legacy) confirmConfig(result, 'model', previous.id, value)
        else if (result !== null && (!isObj(result) || ('sessionId' in result && result.sessionId !== sessionId))) malformedModels()
        if (changing && before === tr.currentContext()) tr.clearContext()
        readConfig(result, { ...previous, current: value })
        if (model.current !== value) throw new Error('CLI가 선택한 모델을 적용하지 않았습니다. 모델을 다시 선택하세요.')
      }
      const run = async () => {
        if (codex && options.resume) {
          const row = index.list(def.id, cwd).find(s => s.sessionId === options.resume)
          if (row) await importCodexSession(codex, row)
          if (closed || dead) return
        }
        const init = await request('initialize', {
          protocolVersion: 1,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, session: { notices: {} } },
          clientInfo: { name: 'wwg', title: 'WWG', version: WWG_VERSION },
        })
        if (!isObj(init) || (init.protocolVersion === undefined ? !isObj(init.agentCapabilities) : init.protocolVersion !== 1) ||
            (init.agentCapabilities !== undefined && !isObj(init.agentCapabilities))) throw new Error('CLI의 ACP 초기화 응답을 확인할 수 없습니다.')
        const caps = isObj(init.agentCapabilities) ? init.agentCapabilities : {}
        if (teamBridge && isObj(caps.mcpCapabilities) && caps.mcpCapabilities.http === true &&
            !child && !ephemeral && !reviewOnly && !closed && !dead) {
          try {
            const { startTeamHttp } = await import('./team-http')
            teamServer = await startTeamHttp(teamBridge.propose)
            if (closed || dead) { teamServer.close(); return }
          } catch { /* 로컬 연결이 막힌 환경에서는 본문으로 인계한다. */ }
        }
        const openSession = async (method: string, sessionId?: string) => {
          const params = { cwd, ...(sessionId && { sessionId }) }
          const before = startingUpdates
          try {
            return await request(method, { ...params, mcpServers:teamServer ? [teamServer.config] : [] })
          } catch (err) {
            // HTTP 지원을 알리고도 등록 형식을 모르는 구버전만 초기화 한 번 재시도한다.
            // 로그인·권한 거부나 일부 재생까지 마친 연결은 재시도하지 않는다. 질문은 아직 전송 전이다.
            const message = err instanceof Error ? err.message : ''
            if (!teamServer || closed || dead || before !== startingUpdates ||
                ['auth','access','network','timeout','quota'].includes(cliCause(message)) ||
                !/mcp/i.test(message) || !/unsupported|not supported|unknown field|unrecognized|not implemented/i.test(message) ||
                /authentication|permission|denied|forbidden|policy/i.test(message)) throw err
            teamServer.close()
            teamServer = undefined
            return request(method,{ ...params,mcpServers:[] })
          }
        }
        const imageInput = isObj(caps.promptCapabilities) && caps.promptCapabilities.image === true
        if (options.resume) {
          // ACP v1에서 load는 기록을 다시 보내고 resume은 대화 맥락만 복원한다.
          const canResume = isObj(caps.sessionCapabilities) && isObj(caps.sessionCapabilities.resume)
          if (caps.loadSession !== true && !canResume) throw new Error(`${def.name}는 지난 세션 이어 하기를 지원하지 않습니다.`)
          resumedWithoutHistory = caps.loadSession !== true
          const method = resumedWithoutHistory ? 'session/resume' : 'session/load'
          const restored = await openSession(method,options.resume)
          // 일부 CLI는 복원 성공 시 null을 보낸다. ID를 명시했다면 요청한 대화여야 한다.
          if (restored !== null && (!isObj(restored) || ('sessionId' in restored && restored.sessionId !== options.resume))) {
            throw new Error('CLI의 세션 복원 응답을 확인할 수 없습니다.')
          }
          // session/load 중 먼저 재생된 설정은 결과가 비어 있어도 유효하다.
          readConfig(restored, model, isObj(restored) && restored.configOptions != null ? null : effort)
          sessionId = options.resume
          tr.flush()
        } else {
          const created = await openSession('session/new')
          if (!isObj(created) || !identifier(created.sessionId)) throw new Error(`${def.name}가 세션을 만들지 못했습니다.`)
          sessionId = created.sessionId
          readConfig(created)
          for (const event of early) if (event.sessionId === sessionId) updateSession(event)
          early.length = 0
        }
        if (options.model && options.model !== model?.current) await setModel(options.model)
        if (acpEffort && effort?.choices.some((c) => c.value === acpEffort)) await setEffort(acpEffort)
        // 재연결 시 첫 프롬프트보다 먼저 적용한다. 다른 대화의 풀 액세스는 상속하지 않는다.
        const limited = reviewOnly || ephemeral || options.persistSession === false
        if (limited && permissions.choices.includes('readOnly')) await setAcpMode('readOnly')
        else if (!limited && acpMode) await setAcpMode(acpMode)
        else if (permissions.current === 'fullAccess') await setAcpMode(permissions.choices.includes('default') ? 'default' : 'readOnly')
        else if (options.permissionMode === 'plan' && permissions.plan) await setAcpMode('plan')
        live = true
        lastMode = JSON.stringify(modeState())
        out.push({ type: 'system', subtype: 'init', session_id: sessionId, resumedWithoutHistory, supportsReplay: caps.loadSession === true,
          supportsResume: caps.loadSession === true || (isObj(caps.sessionCapabilities) && isObj(caps.sessionCapabilities.resume)),
          imageInput, model: model?.current ?? null, ...modeState() } as unknown as SDKMessage)
        out.push(state('idle'))
        let floor: number | null = null
        let lastTurn = Date.now()
        for await (const user of prompt) {
          if (canceledDuringInit) {
            canceledDuringInit = false
            out.push(errorResult('작업을 중단했습니다.'))
            out.push(state('idle'))
            continue
          }
          aborter.abort()
          aborter = new AbortController()
          const content = user.message.content
          const blocks = Array.isArray(content) ? content : []
          const text = typeof content === 'string' ? content : blocks.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n')
          const pictures = blocks.flatMap(b => b.type === 'image' && b.source.type === 'base64'
            ? [{ type: 'image', data: b.source.data, mimeType: b.source.media_type }] : [])
          if (!ephemeral) {
            try {
              index.touch({ ...(delegated || child ? { subagent: true } : {}), ...(codex && { codexLocal: true }),
                agent: def.id, sessionId, dir: cwd, title: withoutLibrary(text).trim().slice(0, 60) || (pictures.length ? '이미지' : ''), lastModified: Date.now() })
            } catch {
              console.error('WWG: 세션 목록 저장 실패') // 목록에 안 보일 뿐 대화는 계속한다
            }
          }
          out.push(state('running'))
          try {
            if (pictures.length && !imageInput) throw new Error('이미지 첨부 방식을 확인하지 못했습니다. 다시 보내세요.')
            // ACP는 실제로 compact 명령과 사용량을 보낸 세션에만 요청한다.
            // 명령을 따로 보내야 사용자 글이나 스킬 안내가 명령에 섞이지 않는다.
            const before = compact && tr.canCompact() ? await tr.getContextUsage().catch(() => null) : null
            if (aborter.signal.aborted) throw new Error('작업을 중단했습니다.')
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
            if (onMeter && textModule) textMeter = (await textModule)?.textStream(sessionId, onMeter, def.id === 'codex' ? 'codex' : 'cli')
            let response: unknown
            try {
              if (aborter.signal.aborted) throw new Error('작업을 중단했습니다.')
              response = await request('session/prompt', { sessionId, prompt: payload })
            } finally {
              meter?.finish()
              meter = undefined
              textMeter?.finish(isObj(response) && response.stopReason !== 'cancelled' ? tr.reportedUsage(response) : null)
              textMeter = undefined
            }
            lastTurn = Date.now()
            tr.result(response, model?.current ?? def.id)
          } catch (err) {
            tr.flush()
            out.push({ type: 'system', subtype: 'status', status: null } as unknown as SDKMessage)
            out.push(errorResult(hideLink(err instanceof Error ? err.message : String(err))))
          }
          aborter.abort()
          out.push(state('idle'))
        }
      }
      void run()
        .catch((err) => {
          // 프로세스가 죽어서 난 오류면 die가 이미 알렸다
          if (dead) return
          const message = hideLink(err instanceof Error ? err.message : String(err))
          const hint = cliCause(message) === 'auth' && options.persistSession !== false
            ? `\n터미널에서 \`${def.login ?? def.command}\`를 실행해 로그인과 설정을 확인하세요.` : ''
          fail(new Error(message + hint))
        })
        .finally(() => {
          finished = true
          out.end()
          terminate()
        })

      return {
        async *[Symbol.asyncIterator]() {
          yield* out.iterable
          if (fatal && !closed) throw fatal
        },
        interrupt: async () => {
          aborter.abort()
          if (!live) canceledDuringInit = true
          else write({ method: 'session/cancel', params: { sessionId } })
          return undefined
        },
        // 모델은 에이전트가 고를 수 있다고 알려 준 경우(OpenCode 등)에만 바꾼다. 권한은 세션에서 제공한 모드와 WWG의 승인 규칙을 쓴다
        processId: () => !dead && !closed && !finished && proc.exitCode === null && proc.signalCode === null ? proc.pid : undefined,
        supportedModels: async () => model?.choices ?? [],
        setModel,
        acpEffort: () => effort,
        acpTeamTool: () => !!teamServer && live && !closed && !dead,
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
          terminate()
          failAll(new Error('닫힘'))
        },
      }
    },
  }
}
