import type { BgTask } from './types'

const KEEP = 20
const ENDED = ['completed', 'failed', 'stopped']

function upsertRunning(tasks: BgTask[], raw: unknown): BgTask[] {
  if (typeof raw !== 'object' || raw === null) return tasks
  const t = raw as Record<string, unknown>
  if (typeof t.task_id !== 'string' || t.ambient === true) return tasks
  const kind = typeof t.subagent_type === 'string' ? t.subagent_type : typeof t.task_type === 'string' ? t.task_type : 'task'
  const next: BgTask = { id: t.task_id, description: typeof t.description === 'string' ? t.description : '', kind, status: 'running' }
  return tasks.some((x) => x.id === next.id) ? tasks.map((x) => (x.id === next.id ? next : x)) : [...tasks, next]
}

export function applyTaskMessage(tasks: BgTask[], msg: Record<string, unknown>): BgTask[] {
  let next = tasks
  if (msg.subtype === 'task_started') {
    next = upsertRunning(tasks, msg)
  } else if (msg.subtype === 'background_tasks_changed' && Array.isArray(msg.tasks)) {
    // 목록에 없다고 지우지 않는다. 끝난 작업은 task_notification이 알려 준다.
    next = msg.tasks.reduce<BgTask[]>(upsertRunning, tasks)
  } else if (msg.subtype === 'task_notification' && typeof msg.status === 'string' && ENDED.includes(msg.status)) {
    // 잘 끝났거나 멈춘 작업은 바로 뺀다. 실패한 것만 남겨 놓치지 않게 한다
    next = msg.status === 'failed' ? tasks.map((x) => (x.id === msg.task_id ? { ...x, status: 'failed' as const } : x)) : tasks.filter((x) => x.id !== msg.task_id)
  }
  return next.length > KEEP ? next.slice(-KEEP) : next
}
