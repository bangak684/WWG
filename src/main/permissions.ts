import type { PendingRequest, Question, RequestAnswer } from '../shared/types'

export const DENY_MESSAGE = '사용자가 거절했습니다'
export const CANCEL_MESSAGE = '요청이 취소되었습니다'
export type AskResult =
  | { behavior: 'allow'; updatedInput: Record<string, unknown> }
  | { behavior: 'deny'; message: string }

type Waiting = { request: PendingRequest; input: Record<string, unknown>; resolve: (r: AskResult) => void }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const text = (v: unknown): string => (typeof v === 'string' ? v : '')

// 모델이 만든 입력이라 모양을 믿지 않는다. 화면이 그릴 수 있는 모양만 남긴다.
function toQuestions(raw: unknown): Question[] {
  if (!Array.isArray(raw)) return []
  return raw.filter(isObject).filter((q) => typeof q.question === 'string').map((q) => ({
    question: q.question as string,
    header: text(q.header),
    options: Array.isArray(q.options) ? q.options.filter(isObject).filter((o) => typeof o.label === 'string').map((o) => ({ label: o.label as string, description: text(o.description) })) : [],
    multiSelect: q.multiSelect === true,
  }))
}

export class PendingRequests {
  private waiting = new Map<string, Waiting>()
  private onChange: (pending: PendingRequest[]) => void

  constructor(onChange: (pending: PendingRequest[]) => void) {
    this.onChange = onChange
  }

  // SDK의 canUseTool에 그대로 넘길 수 있는 모양
  ask(toolName: string, input: Record<string, unknown>, opts: { signal: AbortSignal; toolUseID: string }): Promise<AskResult> {
    const id = opts.toolUseID
    const questions = toolName === 'AskUserQuestion' ? toQuestions(input.questions) : []
    const request: PendingRequest = questions.length ? { id, kind: 'question', questions } : { id, kind: 'permission', toolName, input }
    return new Promise((resolve) => {
      if (opts.signal.aborted) return resolve({ behavior: 'deny', message: CANCEL_MESSAGE })
      this.waiting.set(id, { request, input, resolve })
      opts.signal.addEventListener('abort', () => this.settle(id, { behavior: 'deny', message: CANCEL_MESSAGE }), { once: true })
      this.onChange(this.list())
    })
  }

  answer(id: string, answer: RequestAnswer): boolean {
    const w = this.waiting.get(id)
    if (!w) return false
    // 요청 종류와 맞는 답만 허용으로 친다. 나머지는 모두 거부다.
    if (w.request.kind === 'question' && answer.kind === 'answers') return this.settle(id, { behavior: 'allow', updatedInput: { ...w.input, answers: answer.answers } })
    if (w.request.kind === 'permission' && answer.kind === 'allow') return this.settle(id, { behavior: 'allow', updatedInput: w.input })
    return this.settle(id, { behavior: 'deny', message: DENY_MESSAGE })
  }

  list(): PendingRequest[] {
    return [...this.waiting.values()].map((w) => w.request)
  }

  cancelAll(): void {
    for (const id of [...this.waiting.keys()]) this.settle(id, { behavior: 'deny', message: CANCEL_MESSAGE })
  }

  private settle(id: string, result: AskResult): boolean {
    const w = this.waiting.get(id)
    if (!w) return false
    this.waiting.delete(id)
    w.resolve(result)
    this.onChange(this.list())
    return true
  }
}
