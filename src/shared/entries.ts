import { BROKEN_PICTURE, pictureOf } from './pictures'
import { toolPictures, type ToolPictureContext } from './toolPictures'
import { resourceLink } from './links'
import type { Entry, EntryOp } from './types'

// SDK의 실시간 메시지와 getSessionMessages()의 SessionMessage가 함께 만족하는 모양
export type RawMessage = { type: string; uuid?: string; message?: unknown; parent_tool_use_id?: string | null; isSynthetic?: boolean; isMeta?: boolean; pictureContext?: ToolPictureContext }
export const RESULT_LIMIT = 20_000

type Block = Record<string, unknown>
const isBlock = (v: unknown): v is Block => typeof v === 'object' && v !== null

// V8의 slice는 원본 문자열을 참조할 수 있다. 화면에 남기는 부분만 독립적으로 복사한다.
const clip = (text: string): string => (text.length > RESULT_LIMIT ? structuredClone(text.slice(0, RESULT_LIMIT)) + '\n… (잘림)' : text)

function joinText(blocks: unknown[]): string {
  return blocks
    .filter(isBlock)
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('\n')
}

// 슬래시 명령(자동 압축의 /compact)과 그 출력. 사용자가 쓴 글이 아니라서 대화에 넣지 않는다
const COMMAND_TRACE = /^\s*(<local-command-(stdout|stderr)>|<command-(name|message)>|\/compact\s*$)/

// 압축된 세션의 기록은 요약 글로 시작한다. 기록에는 따로 표시가 없어서 Claude Code가 쓰는 첫 문장으로 알아본다
const COMPACT_SUMMARY = /^This session is being continued from a previous conversation/
export const COMPACTED_NOTE = '이 앞의 대화는 압축되어 요약만 남았습니다.'

export function toOps(raw: RawMessage, seq: number, keep?: (source: string) => string): EntryOp[] {
  if (raw.parent_tool_use_id) return [] // 하위 에이전트의 메시지는 대화에 넣지 않는다
  if (!isBlock(raw.message)) return []
  const content = raw.message.content
  const id = raw.uuid ?? `m${seq}`

  const addAttachment = (ops: EntryOp[], block: unknown, id: string, source = pictureOf(block)) => {
    if (source) {
      const local = raw.pictureContext?.kind === 'read-image' ? raw.pictureContext.file : undefined
      const ref = local && source === BROKEN_PICTURE ? local : source
      ops.push({ op: 'add', entry: { kind: 'assistant', id, text: '', picture: keep?.(ref) ?? ref,
        ...(local && ref.startsWith('data:') && { pictureFallbacks: [local] }) } })
    } else {
      const text = resourceLink(block)
      if (text) ops.push({ op: 'add', entry: { kind: 'assistant', id, text } })
    }
  }

  if (raw.type === 'assistant') {
    if (!Array.isArray(content)) return []
    const ops: EntryOp[] = []
    content.forEach((b, i) => {
      if (!isBlock(b)) return
      if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
        ops.push({ op: 'add', entry: { kind: 'assistant', id: `${id}:${i}`, text: b.text } })
      } else if (b.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') {
        ops.push({ op: 'add', entry: { kind: 'tool', id: b.id, name: b.name, input: b.input } })
      } else addAttachment(ops, b, `${id}:${i}`)
    })
    return ops
  }

  if (raw.type === 'user') {
    const hidden = raw.isSynthetic === true || raw.isMeta === true
    const said = typeof content === 'string' ? content : Array.isArray(content) ? joinText(content) : ''
    if (COMPACT_SUMMARY.test(said)) return [{ op: 'add', entry: { kind: 'note', id, text: COMPACTED_NOTE } }]
    if (typeof content === 'string') return hidden || !content.trim() || COMMAND_TRACE.test(content) ? [] : [{ op: 'add', entry: { kind: 'user', id, text: content } }]
    if (!Array.isArray(content)) return []
    const ops: EntryOp[] = []
    const text = said
    const images = content.filter((b) => isBlock(b) && b.type === 'image').length
    if (!hidden && !COMMAND_TRACE.test(text) && (text.trim() || images)) {
      const previews = images && keep ? content.filter((b) => isBlock(b) && b.type === 'image')
        .map(pictureOf).filter((v): v is string => !!v && v.startsWith('data:')).map(keep) : []
      ops.push({ op: 'add', entry: { kind: 'user', id, text, ...(images ? { images } : {}), ...(previews.length ? { previews } : {}) } })
    }
    for (const b of content) {
      if (!isBlock(b) || b.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue
      const result = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? joinText(b.content) : ''
      const { text: log, refs, alternatives } = toolPictures(result, true, raw.pictureContext)
      ops.push({ op: 'result', toolId: b.tool_use_id, result: clip(log), isError: b.is_error === true })
      const existing = new Set<string>()
      if (Array.isArray(b.content)) {
        b.content.forEach((item, i) => {
          const src = pictureOf(item)
          if (src) existing.add(src)
          addAttachment(ops, item, `picture:${b.tool_use_id}:${i}`, src)
        })
      }
      // 도구 기록 안에 가두지 않는다. 작업을 접거나 이전 대화를 열어도 같은 위치에 남는다.
      if (b.is_error !== true) refs.forEach((src, i) => {
        if (existing.has(src)) return
        const pictureFallbacks = alternatives.get(src)
        ops.push({ op: 'add', entry: { kind: 'assistant', id: `picture:${b.tool_use_id}:file:${i}`,
          text: '', picture: keep?.(src) ?? src, ...(pictureFallbacks && { pictureFallbacks }) } })
      })
    }
    return ops
  }

  return []
}

// 긴 대화의 마지막 배열에만 ID 색인을 붙인다. 이미 화면에 넘긴 배열은 바꾸지 않는다.
// 이전 배열을 분기해 다시 편집할 때는 그 배열로 색인을 새로 만든다.
const INDEX_AT = 256
type Positions = Map<string, number | number[]>
const positions = new WeakMap<Entry[], Positions>()

function entryPositions(entries: Entry[]): Positions {
  const found = positions.get(entries)
  if (found) {
    positions.delete(entries)
    return found
  }
  const index: Positions = new Map()
  for (let i = 0; i < entries.length; ++i) {
    const id = entries[i].id
    const old = index.get(id)
    if (old === undefined) index.set(id, i)
    else if (typeof old === 'number') index.set(id, [old, i])
    else old.push(i)
  }
  return index
}

function indexedOps(entries: Entry[], ops: EntryOp[]) {
  const index = entryPositions(entries)
  let next = entries
  const result = (i: number, op: Extract<EntryOp, { op: 'result' }>) => {
    const item = next[i]
    if (item.kind !== 'tool') return
    if (next === entries) next = entries.slice()
    next[i] = { ...item, result: op.result, isError: op.isError }
  }
  for (const op of ops) {
    if (op.op === 'add') {
      const id = op.entry.id
      const i = index.get(id)
      if (i === undefined) {
        index.set(id, next.length)
        if (ops.length === 1) next = entries.concat([op.entry])
        else {
          if (next === entries) next = entries.slice()
          next.push(op.entry)
        }
      } else {
        // 갈라낸 대화에는 같은 ID가 여러 개 있을 수 있다. 교체는 첫 항목만 한다.
        if (next === entries) next = entries.slice()
        next[typeof i === 'number' ? i : i[0]] = op.entry
      }
    } else {
      const i = index.get(op.toolId)
      if (typeof i === 'number') result(i, op)
      else if (i) for (const k of i) result(k, op)
    }
  }
  if (next.length >= INDEX_AT) positions.set(next, index)
  return next
}

export function applyOps(entries: Entry[], ops: EntryOp[]): Entry[] {
  if (!ops.length) return entries
  // 한 번에 연 과거 기록은 읽기만 할 수도 있다. 다음 변경 전에는 색인을 계속 들고 있지 않는다.
  if (!entries.length && ops.length > 1) {
    const byId = new Map<string, Entry>()
    for (const op of ops) {
      if (op.op === 'add') byId.set(op.entry.id, op.entry)
      else {
        const tool = byId.get(op.toolId)
        if (tool?.kind === 'tool') byId.set(op.toolId, { ...tool, result: op.result, isError: op.isError })
      }
    }
    return Array.from(byId.values())
  }
  if (entries.length >= INDEX_AT || ops.length >= 8) return indexedOps(entries, ops)
  // 실시간 변경은 보통 한두 건이다. 필요한 경우에만 배열을 한 번 복사한다.
  let next = entries
  for (const op of ops) {
    if (op.op === 'add') {
      const i = next.findIndex((e) => e.id === op.entry.id)
      if (next === entries) next = entries.slice()
      if (i < 0) next.push(op.entry)
      else next[i] = op.entry
    } else {
      for (let i = 0; i < next.length; i++) {
        const e = next[i]
        if (e.kind !== 'tool' || e.id !== op.toolId) continue
        if (next === entries) next = entries.slice()
        next[i] = { ...e, result: op.result, isError: op.isError }
      }
    }
  }
  return next
}
