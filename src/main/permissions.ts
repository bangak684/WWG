import type { AskOptions } from '../shared/allowRules'
import type { PendingRequest, Question, RequestAnswer } from '../shared/types'

export const DENY_MESSAGE = '사용자가 거절했습니다'
export const CANCEL_MESSAGE = '요청이 취소되었습니다'
export type AskResult =
  | { behavior: 'allow'; updatedInput: Record<string, unknown> }
  | { behavior: 'deny'; message: string }

// "항상 허용". always는 이 요청에 저장할 규칙이 있으면 그 이름과 저장 함수를 준다
export type Always = { labels: string[]; save: () => void }
export type AlwaysPolicy = {
  autoAllow?: (toolName: string, input: Record<string, unknown>) => boolean // 저장된 규칙에 맞아 묻지 않고 허용할 호출인가
  always?: (toolName: string, input: Record<string, unknown>, opts: AskOptions) => Always | null
}

type Waiting = { request: PendingRequest; input: Record<string, unknown>; always: Always | null; resolve: (r: AskResult) => void }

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
  private closed = false
  private onChange: (pending: PendingRequest[]) => void
  private policy: AlwaysPolicy

  constructor(onChange: (pending: PendingRequest[]) => void, policy: AlwaysPolicy = {}, private readonly isStopping?: () => boolean) {
    this.onChange = onChange
    this.policy = policy
  }

  // SDK의 canUseTool에 그대로 넘길 수 있는 모양
  ask(toolName: string, input: Record<string, unknown>, opts: { signal: AbortSignal; toolUseID: string } & AskOptions): Promise<AskResult> {
    const id = opts.toolUseID
    if (this.closed || this.isStopping?.() || opts.signal.aborted || this.waiting.has(id)) return Promise.resolve({ behavior: 'deny', message: CANCEL_MESSAGE })
    const questions = toolName === 'AskUserQuestion' ? toQuestions(input.questions) : []
    if (toolName !== 'AskUserQuestion' && this.policy.autoAllow?.(toolName, input)) return Promise.resolve({ behavior: 'allow', updatedInput: input })
    const always = questions.length || toolName === 'AskUserQuestion' ? null : (this.policy.always?.(toolName, input, opts) ?? null)
    const request: PendingRequest = questions.length
      ? { id, kind: 'question', questions }
      : { id, kind: 'permission', toolName, input, ...(always ? { always: always.labels } : {}) }
    return new Promise((resolve) => {
      const cancel = () => this.settle(id, { behavior: 'deny', message: CANCEL_MESSAGE })
      this.waiting.set(id, { request, input, always, resolve: result => {
        opts.signal.removeEventListener('abort', cancel)
        resolve(result)
      } })
      opts.signal.addEventListener('abort', cancel, { once: true })
      this.onChange(this.list())
    })
  }

  answer(id: string, answer: RequestAnswer): boolean {
    const w = this.waiting.get(id)
    if (!w) return false
    // 요청 종류와 맞는 답만 허용으로 친다. 나머지는 모두 거부다.
    if (w.request.kind === 'question' && answer.kind === 'answers') return this.settle(id, { behavior: 'allow', updatedInput: { ...w.input, answers: answer.answers } })
    if (w.request.kind === 'permission' && answer.kind === 'allow') return this.settle(id, { behavior: 'allow', updatedInput: w.input })
    if (w.request.kind === 'permission' && answer.kind === 'allowAlways' && w.always) {
      // 이 호출은 먼저 허용한다. 저장이 실패해도 사용자가 허용한 호출이다
      const done = this.settle(id, { behavior: 'allow', updatedInput: w.input })
      try {
        w.always.save()
      } catch {
        console.error('WWG: 항상 허용 규칙 저장 실패')
      }
      return done
    }
    return this.settle(id, { behavior: 'deny', message: DENY_MESSAGE })
  }

  list(): PendingRequest[] {
    return [...this.waiting.values()].map((w) => w.request)
  }

  cancelAll(): void {
    if (!this.waiting.size) return
    const waiting = [...this.waiting.values()]
    this.waiting.clear()
    for (const item of waiting) item.resolve({ behavior: 'deny', message: CANCEL_MESSAGE })
    this.onChange([])
  }

  // 일시 중단은 현재 대기만 취소한다. 종료된 실행의 콜백은 다시 승인할 수 없다.
  close(): void {
    this.closed = true
    this.cancelAll()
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
