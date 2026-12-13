import type { Question } from '../../shared/types'

// 한글 조합 중의 Enter는 글자를 확정할 뿐이다. 그때 보내면 마지막 글자가 잘리거나 두 번 간다.
export function shouldSend(e: { key: string; shiftKey: boolean; isComposing: boolean }): boolean {
  return e.key === 'Enter' && !e.shiftKey && !e.isComposing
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
  const answers: Record<string, string | string[]> = {}
  for (const q of questions) {
    const typed = freeText[q.question]?.trim()
    const picked = picks[q.question] ?? []
    if (typed) answers[q.question] = typed
    else if (picked.length) answers[q.question] = q.multiSelect ? picked : picked[0]
  }
  return answers
}

// Electron이 붙이는 "Error invoking remote method ..." 머리말을 뗀다
export function errorText(err: unknown): string {
  return String(err instanceof Error ? err.message : err).replace(/^Error invoking remote method '[^']*': (Error: )?/, '')
}

export function clip(text: string, limit: number): string {
  return text.length > limit ? text.slice(0, limit) + '\n… (잘림)' : text
}
