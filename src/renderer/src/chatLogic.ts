import { findModel, modelLabel } from '../../shared/models'
import { CLAUDE, type Entry, type ModelChoice, type PendingRequest, type Question, type SessionView } from '../../shared/types'

export const freshSession = (view: Pick<SessionView, 'key' | 'entries'>) => view.key.startsWith('new:') && view.entries.length === 0

export function showStart(view: Pick<SessionView, 'key' | 'entries' | 'state' | 'pending' | 'streamingText'>) {
  return freshSession(view) && view.state === 'idle' && !view.pending.length && !view.streamingText
}

export function inputGuide(imageInput?: boolean) {
  return {
    attach: '이미지나 파일 첨부',
    hint: imageInput === false
      ? '이미지 끌어 놓기 또는 붙여넣기 · 이 CLI에는 파일 경로로 전달합니다.'
      : '이미지를 끌어 놓거나 붙여넣으세요. 다른 파일은 경로가 입력됩니다.',
  }
}

export { findModel }

export function startModel(view: Pick<SessionView, 'agent' | 'model'>, models: ModelChoice[]) {
  return findModel(models, view.model)?.displayName ?? modelLabel(view.model) ?? (view.agent === CLAUDE ? '기본 모델' : '모델 이름을 아직 받지 못했습니다.')
}

export function modelStatus(models: ModelChoice[] | null | 'error') {
  if (models === null) return '모델 목록 읽는 중…'
  if (models === 'error') return '모델 목록을 읽지 못했습니다.'
  return models.length ? null : '모델 목록이 없습니다.'
}

const PAGE = 200

export function threadStart(entries: Entry[], first?: string, more = false) {
  const index = first === undefined ? -1 : entries.findIndex((entry) => entry.id === first)
  return Math.max(0, (index < 0 ? entries.length - PAGE : index) - (more ? PAGE : 0))
}

export function readingRange(first: string | undefined, away: boolean, expanded: boolean) {
  return { first: away || expanded ? first : undefined, away }
}

export function restoreTop(scrollTop: number, offset: number, saved: number, height = Infinity) {
  return scrollTop + offset - (saved <= -height ? 0 : saved)
}

type Match = { node: object; offset: number }

export function matchIndex(found: Match[], previous: Match | undefined, index: number) {
  const same = previous && found.findIndex((hit) => hit.node === previous.node && hit.offset === previous.offset)
  return same !== undefined && same >= 0 ? same : index < found.length ? index : 0
}

type CardPosition = Pick<PendingRequest, 'id' | 'kind'> & { top: number; bottom: number; sessionKey?: string }

export function requestJump(cards: CardPosition[], top: number, bottom: number) {
  const below = cards.filter((card) => card.top >= bottom)
  const hidden = below.length ? below : cards.filter((card) => card.bottom <= top)
  if (!hidden.length) return null
  const questions = hidden.filter((card) => card.kind === 'question').length
  const label = questions === hidden.length ? `질문 ${questions}건` : hidden.length === 1 ? '승인 요청' : `응답 ${hidden.length}건`
  return { id: hidden[0].id, ...(hidden[0].sessionKey && { sessionKey: hidden[0].sessionKey }), label: `${label} 보기 ${below.length ? '↓' : '↑'}` }
}

// 보내는 동안 다른 세션에 다녀오면 같은 카드가 다시 만들어질 수 있다.
const answering = new Set<string>()
export function sendAnswer(session: string, request: string, send: () => Promise<void>) {
  const id = JSON.stringify([session, request])
  if (answering.has(id)) return null
  answering.add(id)
  return send().finally(() => answering.delete(id))
}

export function workOpen(entries: Entry[], live: boolean, opened: ReadonlySet<string>) {
  return live || entries.some((entry) => opened.has(entry.id))
}

export type ThreadItem = { kind: 'entry'; entry: Entry } | { kind: 'work'; id: string; entries: Entry[]; current: boolean }

// 한 턴(사용자 글 하나에 대한 작업)에서 나온 도구 기록과 중간 글을 한 묶음으로 만든다.
// 마지막 도구 뒤의 글이 답이라서 묶음 밖에 둔다. current는 마지막 턴의 묶음이라는 뜻이다.
export function groupTurns(entries: Entry[]): ThreadItem[] {
  const items: ThreadItem[] = []
  let turn: Entry[] = []
  const flush = (current: boolean) => {
    const cut = turn.findLastIndex((e) => e.kind === 'tool') + 1
    const work = cut > 1 ? turn.slice(0, cut) : [] // 하나뿐이면 묶어도 줄어들지 않는다
    if (work.length) items.push({ kind: 'work', id: work[0].id, entries: work, current })
    for (const entry of turn.slice(work.length)) items.push({ kind: 'entry', entry })
    turn = []
  }
  for (const entry of entries) {
    // 이미지 결과는 중간에 오더라도 도구 기록을 접을 때 사라지지 않게 한다.
    const visual = entry.kind === 'assistant' && (entry.picture || /!\[[^\]\n]*\]\(|\.(?:png|jpe?g|gif|webp)(?:\s|[)`]|$)/i.test(entry.text))
    const board = 'decisionId' in entry && !!entry.decisionId
    if (entry.kind !== 'user' && entry.kind !== 'note' && !visual && !board) {
      turn.push(entry)
      continue
    }
    flush(false)
    items.push({ kind: 'entry', entry })
  }
  flush(true)
  return items
}

const TOOL_LABEL: Record<string, string> = { Edit: '편집', Write: '편집', MultiEdit: '편집', NotebookEdit: '편집', Bash: '명령', Read: '읽기', Grep: '검색', Glob: '검색', WebSearch: '검색', Agent: '하위 에이전트', Task: '하위 에이전트' }

// 묶음을 접었을 때 보이는 한 줄. 처음 나온 종류부터 센다
export function workSummary(entries: Entry[]): string {
  const counts = new Map<string, number>()
  for (const e of entries) {
    if (e.kind !== 'tool') continue
    const label = TOOL_LABEL[e.name] ?? '그 밖'
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  return [...counts].map(([label, n]) => `${label} ${n}`).join(', ')
}

// 한글 조합 중의 Enter는 글자를 확정할 뿐이다. 그때 보내면 마지막 글자가 잘리거나 두 번 간다.
export function shouldSend(e: { key: string; shiftKey: boolean; isComposing: boolean; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; repeat?: boolean; defaultPrevented?: boolean }, reserveMetaEnter = false): boolean {
  return e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.isComposing && !e.defaultPrevented && !e.repeat && !(e.metaKey && reserveMetaEnter)
}

export function questionEnter(e: Parameters<typeof shouldSend>[0] & { keyCode?: number }, input: boolean) {
  if (e.key !== 'Enter') return null
  if (e.keyCode === 229 || !shouldSend(e, true)) return 'block'
  return input ? 'submit' : null
}

type Attached = { id: number; name: string; size: number; upload: File }
export type Draft = { nextEffort?: string | null; reading?: boolean; files?: (import('../../shared/desk').DeskFile & { upload?: File; fromJob?: string })[]; text: string; images: Attached[]; sending: boolean; sentPrefix?: string; error: string | null }

export function initialDraft(existing: Draft | undefined, seed: string): Draft {
  return existing ?? { text: seed, images: [], sending: false, error: null }
}

export function editDraft(draft: Draft, text: string): Draft {
  if (!draft.sending) return { ...draft, text }
  // 원문을 한 번 지웠다면 같은 글을 다시 써도 새 입력이다.
  const prefix = draft.sentPrefix ?? draft.text
  return { ...draft, text, sentPrefix: text.startsWith(prefix) ? prefix : '' }
}

export function draftAfterSend(current: Draft, sent: Draft, success: boolean, error = current.error): Draft {
  const { sentPrefix = sent.text, ...draft } = current
  if (!success) return { ...draft, sending: false, error }
  return {
    ...draft,
    ...(sent.nextEffort !== undefined && sent.nextEffort === current.nextEffort ? { nextEffort: undefined } : {}),
    text: draft.text.startsWith(sentPrefix) ? draft.text.slice(sentPrefix.length) : draft.text,
    ...(draft.files ? { files: draft.files.filter((f) => !sent.files?.includes(f)) } : {}),
    images: draft.images.filter((img) => !sent.images.includes(img)),
    sending: false,
  }
}

// 도구가 무엇을 하는지 가장 잘 보여 주는 인자부터 고른다
const SUMMARY_KEYS = ['command', 'file_path', 'path', 'pattern', 'url', 'query', 'description', 'prompt', 'skill']

export function toolSummary(_name: string, input: unknown): string {
  if (typeof input !== 'object' || input === null) return ''
  const values = input as Record<string, unknown>
  const picked = SUMMARY_KEYS.map((k) => values[k]).find((v) => typeof v === 'string') ?? Object.values(values).find((v) => typeof v === 'string')
  return typeof picked === 'string' ? picked.replace(/\s+/g, ' ').trim().slice(0, 120) : ''
}

// 직접 쓴 글이 있으면 고른 것 대신 그 글을 쓴다. 답하지 않은 질문은 넣지 않는다.
export function buildAnswers(questions: Question[], picks: Record<string, string[]>, freeText: Record<string, string>): Record<string, string | string[]> {
  const answers: Record<string, string | string[]> = Object.create(null)
  for (const q of questions) {
    const typed = Object.hasOwn(freeText, q.question) && freeText[q.question].trim()
    const picked = Object.hasOwn(picks, q.question) ? picks[q.question] : []
    if (typed) answers[q.question] = typed
    else if (picked.length) answers[q.question] = q.multiSelect ? picked : picked[0]
  }
  return answers
}

export function visiblePicks(picked: string[] | undefined, text: string | undefined) {
  return text?.trim() ? [] : picked ?? []
}

export function readyAnswers(questions: Question[], picks: Record<string, string[]>, freeText: Record<string, string>, sending: boolean) {
  const answers = buildAnswers(questions, picks, freeText)
  return !sending && questions.every((q) => Object.hasOwn(answers, q.question)) ? answers : null
}

// Electron이 붙이는 "Error invoking remote method ..." 머리말을 뗀다
export function errorText(err: unknown): string {
  return String(err instanceof Error ? err.message : err).replace(/^Error invoking remote method '[^']*': (Error: )?/, '')
}

export function clip(text: string, limit: number): string {
  return text.length > limit ? text.slice(0, limit) + '\n… (잘림)' : text
}

// 찾는 말이 나오는 자리들. 대소문자를 가리지 않고, 겹치지 않게 센다
export function findIn(text: string, query: string): number[] {
  if (!query) return []
  const hay = text.toLowerCase()
  const needle = query.toLowerCase()
  const found: number[] = []
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) found.push(i)
  return found
}

// 대화를 다른 곳에 붙여 넣을 Markdown으로 옮긴다. 도구 기록과 알림은 뺀다
export function toMarkdown(title: string, entries: Entry[]): string {
  const parts = [`# ${title}`]
  for (const e of entries) {
    if (e.kind === 'user') parts.push('## 나', ...(e.text.trim() ? [e.text.trim()] : []), ...(e.images ? [`(이미지 ${e.images}장)`] : []))
    else if (e.kind === 'assistant') parts.push('## 답', e.picture ? '(이미지)' : e.text.trim())
    else if (e.kind === 'error') parts.push(`> 오류: ${e.text.trim()}`)
  }
  return parts.join('\n\n') + '\n'
}

export function lastUserText(entries: Entry[]): string {
  const last = entries.findLast((e) => e.kind === 'user')
  return last?.kind === 'user' ? last.text : ''
}

// 걸린 시간을 짧게
export function elapsed(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000))
  if (sec < 60) return `${sec}초`
  const min = Math.floor(sec / 60)
  return min < 60 ? `${min}분 ${sec % 60}초` : `${Math.floor(min / 60)}시간 ${min % 60}분`
}
