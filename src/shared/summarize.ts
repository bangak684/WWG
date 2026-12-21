// shortcut: TodoWrite만 읽는다(WWG가 띄운 세션은 CLAUDE_CODE_ENABLE_TASKS=0으로 TodoWrite를 쓴다).
// 다른 곳에서 만든 세션의 TaskCreate/TaskUpdate 기록까지 복원해야 하면 tool_use_result의 task.id 연결을 추가한다.
import type { Entry, EntryOp, SessionState, SessionSummary, Todo } from './types'

const STATUSES = ['pending', 'in_progress', 'completed']

function toTodo(v: unknown): Todo | null {
  if (typeof v !== 'object' || v === null) return null
  const { content, status, activeForm } = v as Record<string, unknown>
  if (typeof content !== 'string' || typeof status !== 'string' || !STATUSES.includes(status)) return null
  const todo: Todo = { content, status: status as Todo['status'] }
  if (typeof activeForm === 'string') todo.activeForm = activeForm
  return todo
}

export function summarize(entries: Entry[]): SessionSummary {
  const first = entries.find((e) => e.kind === 'user')
  const last = entries.findLast((e) => e.kind === 'tool' && e.name === 'TodoWrite')
  const raw = last?.kind === 'tool' ? (last.input as { todos?: unknown } | null)?.todos : null
  const todos = Array.isArray(raw) ? raw.map(toTodo).filter((t) => t !== null) : []
  return {
    goal: first ? first.text.trim() : null,
    todos,
    todoDone: todos.filter((t) => t.status === 'completed').length,
    todoTotal: todos.length,
  }
}

// 새 항목이 뒤에 붙거나 도구 결과만 도착한 경우 기존 목표와 할 일을 다시 찾지 않는다.
// ID가 겹쳐 기존 항목을 교체했다면 종류도 바뀔 수 있으므로 전체 기록으로 확인한다.
export function summaryAfter(previous: SessionSummary, size: number, entries: Entry[], ops: EntryOp[]) {
  let expected = size
  for (const op of ops) {
    if (op.op !== 'add') continue
    const entry = op.entry
    if ((entry.kind === 'user' && previous.goal === null) || (entry.kind === 'tool' && entry.name === 'TodoWrite')) return summarize(entries)
    expected++
  }
  return entries.length === expected ? previous : summarize(entries)
}

// 하위 작업 목록은 보지 않는다. 백그라운드 작업이 남은 동안 SDK가 running을 계속 보고한다.
export function deriveState(input: { sdkState: 'idle' | 'running' | 'requires_action' | null; pendingCount: number; errored: boolean }): SessionState {
  if (input.errored) return 'error'
  if (input.pendingCount > 0 || input.sdkState === 'requires_action') return 'requires_action'
  return input.sdkState === 'running' ? 'running' : 'idle'
}
