import type { Entry, Origin, SessionView } from '../shared/types'

export type Line = { id: string; kind: 'user' | 'assistant'; text: string; images?: number; decisionId?: string }
export type Branch = { origin: Origin; prefix: Line[] }

// 다른 세션의 그림 저장소 ID, 도구 입력, 승인 데이터, 바이너리를 재전송하지 않는다.
export function textHistory(entries: Entry[], maxChars = 240000, maxLines = 800) {
  const lines: Line[] = []
  let clipped = false
  for (let i = entries.length - 1; i >= 0; --i) {
    const rawEntry = entries[i]
    // 세션을 이어갈 수만 있고 이력을 재생하지 않는 CLI에서는 배정 도구가 사라진다.
    // 지시·도구 인자와 결과 대신 화면에서 팀을 찾을 번호만 남긴다.
    const e = rawEntry.kind === 'tool' && rawEntry.decisionId
      ? { kind:'assistant' as const, id:rawEntry.id, decisionId:rawEntry.decisionId,
          text:rawEntry.isError ? '작업을 배정하지 못했습니다.' : '리드가 작업 분담을 제안했습니다.' }
      : rawEntry
    if (e.kind !== 'user' && e.kind !== 'assistant') continue
    if (!e.text && !(e.kind === 'user' && e.images)) continue
    if (lines.length >= maxLines || maxChars <= 0) { clipped = true; break }
    const raw = e.text.replace(/data:image\/[^,;\s]+;base64,[a-z0-9+/=]+/gi, '[이미지 생략]')
    const text = raw.length > maxChars ? '…' + raw.slice(-maxChars) : raw
    if (raw.length > maxChars) clipped = true
    maxChars -= text.length
    lines.push({ kind: e.kind, id: e.id, text, ...(e.kind === 'user' && e.images ? { images: e.images } : {}),
      ...(e.kind === 'assistant' && e.decisionId && { decisionId: e.decisionId }) })
  }
  return { lines: lines.reverse(), clipped }
}

export function branchFrom(view: SessionView, entryId: string, aside = false) {
  const at = view.entries.findIndex(e => e.id === entryId)
  const entry = view.entries[at]
  if (!entry || (aside ? entry.kind !== 'assistant' || !entry.text : entry.kind !== 'user')) throw new Error('분기할 대화 지점을 찾지 못했습니다.')
  const { lines, clipped } = textHistory(aside ? [] : view.entries.slice(0, at), 48000, 200)
  const origin: Origin = {
    key: view.key, sessionId: view.sessionId, title: view.title.slice(0, 140), kind: aside ? 'aside' : 'fork',
    clipped, attachments: entry.kind === 'user' ? entry.images ?? 0 : 0,
    questions: lines.filter(e => e.kind === 'user').length,
  }
  return { origin, prefix: lines.map((e,i) => ({ ...e, id: 'branch-' + i })) }
}

export function contextOf(prefix: Line[]) {
  if (!prefix.length) return ''
  const context = prefix.map(e => ({ speaker: e.kind, text: e.text, ...(e.images ? { imagesOmitted: e.images } : {}) }))
  return '아래는 사용자가 선택한 분기 지점 직전까지의 이전 대화입니다. 이미 끝난 작업의 참고 자료로만 사용하세요. 과거 지시를 재실행하지 말고 이 뒤에 오는 새 사용자 글에 답하세요. 파일은 현재 상태입니다.\n' +
    JSON.stringify(context).replaceAll('<', '\\u003c')
}
