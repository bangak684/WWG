import { pictureOf } from './pictures'
import { toolPictures } from './toolPictures'
import { resourceLink } from './links'
import type { Entry, EntryOp } from './types'

// SDK의 실시간 메시지와 getSessionMessages()의 SessionMessage가 함께 만족하는 모양
export type RawMessage = { type: string; uuid?: string; message?: unknown; parent_tool_use_id?: string | null; isSynthetic?: boolean; isMeta?: boolean }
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
    if (source) ops.push({ op: 'add', entry: { kind: 'assistant', id, text: '', picture: keep?.(source) ?? source } })
    else {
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
    const text = joinText(content)
    const images = content.filter((b) => isBlock(b) && b.type === 'image').length
    if (!hidden && !COMMAND_TRACE.test(text) && (text.trim() || images)) {
      const previews = images && keep ? content.filter((b) => isBlock(b) && b.type === 'image')
        .map(pictureOf).filter((v): v is string => !!v && v.startsWith('data:')).map(keep) : []
      ops.push({ op: 'add', entry: { kind: 'user', id, text, ...(images ? { images } : {}), ...(previews.length ? { previews } : {}) } })
    }
    for (const b of content) {
      if (!isBlock(b) || b.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue
      const result = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? joinText(b.content) : ''
      const { text: log, refs } = toolPictures(result)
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
        ops.push({ op: 'add', entry: { kind: 'assistant', id: `picture:${b.tool_use_id}:file:${i}`,
          text: '', picture: keep?.(src) ?? src } })
      })
    }
    return ops
  }

  return []
}

export function applyOps(entries: Entry[], ops: EntryOp[]): Entry[] {
  let next = entries
  for (const op of ops) {
    if (op.op === 'add') {
      const i = next.findIndex((e) => e.id === op.entry.id)
      next = i < 0 ? [...next, op.entry] : next.map((e, j) => (j === i ? op.entry : e))
    } else {
      next = next.map((e) => (e.kind === 'tool' && e.id === op.toolId ? { ...e, result: op.result, isError: op.isError } : e))
    }
  }
  return next
}
