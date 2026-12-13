import type { Entry, EntryOp } from './types'

// SDK의 실시간 메시지와 getSessionMessages()의 SessionMessage가 함께 만족하는 모양
export type RawMessage = { type: string; uuid?: string; message?: unknown; parent_tool_use_id?: string | null; isSynthetic?: boolean; isMeta?: boolean }
export const RESULT_LIMIT = 20_000

type Block = Record<string, unknown>
const isBlock = (v: unknown): v is Block => typeof v === 'object' && v !== null

const clip = (text: string): string => (text.length > RESULT_LIMIT ? text.slice(0, RESULT_LIMIT) + '\n… (잘림)' : text)

function joinText(blocks: unknown[]): string {
  return blocks
    .filter(isBlock)
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('\n')
}

export function toOps(raw: RawMessage, seq: number): EntryOp[] {
  if (raw.parent_tool_use_id) return [] // 하위 에이전트의 메시지는 대화에 넣지 않는다
  if (!isBlock(raw.message)) return []
  const content = raw.message.content
  const id = raw.uuid ?? `m${seq}`

  if (raw.type === 'assistant') {
    if (!Array.isArray(content)) return []
    const ops: EntryOp[] = []
    content.forEach((b, i) => {
      if (!isBlock(b)) return
      if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
        ops.push({ op: 'add', entry: { kind: 'assistant', id: `${id}:${i}`, text: b.text } })
      } else if (b.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') {
        ops.push({ op: 'add', entry: { kind: 'tool', id: b.id, name: b.name, input: b.input } })
      }
    })
    return ops
  }

  if (raw.type === 'user') {
    const hidden = raw.isSynthetic === true || raw.isMeta === true
    if (typeof content === 'string') return hidden || !content.trim() ? [] : [{ op: 'add', entry: { kind: 'user', id, text: content } }]
    if (!Array.isArray(content)) return []
    const ops: EntryOp[] = []
    const text = joinText(content)
    const images = content.filter((b) => isBlock(b) && b.type === 'image').length
    if (!hidden && (text.trim() || images)) ops.push({ op: 'add', entry: { kind: 'user', id, text, ...(images ? { images } : {}) } })
    for (const b of content) {
      if (!isBlock(b) || b.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue
      const result = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? joinText(b.content) : ''
      ops.push({ op: 'result', toolId: b.tool_use_id, result: clip(result), isError: b.is_error === true })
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
