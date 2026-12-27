import type { BgTask, SessionView } from './types'

export function hasLiveSubagents(view: Pick<SessionView, 'subagents'>) {
  return !!view.subagents?.some(r => r.state === 'running' || r.state === 'requires_action')
}

const KEEP = 20
const ENDED = ['completed', 'failed', 'stopped', 'killed', 'paused']
type TaskEvent = Record<string, unknown> & { task_id: string }

function taskFields(raw: unknown): raw is Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const { ambient, is_backgrounded, skip_transcript, status, description, task_type, subagent_type } = raw as Record<string, unknown>
  return [ambient,is_backgrounded,skip_transcript].every(v => v === undefined || typeof v === 'boolean') &&
    (status === undefined || status === 'running' || status === 'pending' || (typeof status === 'string' && ENDED.includes(status))) &&
    [description,task_type,subagent_type].every(v => v === undefined || typeof v === 'string')
}

function taskEvent(raw: unknown): raw is TaskEvent {
  if (!taskFields(raw)) return false
  const { task_id, run_id } = raw
  return typeof task_id === 'string' && !!task_id.trim() &&
    (run_id === undefined || (typeof run_id === 'string' && !!run_id.trim()))
}

// 프로세스가 바뀌면 실행 번호도 초기화한다. 화면의 20개 제한으로 실행 중인 작업을 잃지 않는다.
export function backgroundTasks(previous: BgTask[] = []) {
  return {
    rows: new Map(previous.map(task => [task.id, task])),
    foreground: new Map<string, { kind:string; description:string; run?:string }>(),
    runs: new Map<string, string>(),
    listed: new Map<string, string | undefined>(),
    ended: new Map<string, string>(),
  }
}
type Tasks = ReturnType<typeof backgroundTasks>

const runId = (event: TaskEvent) => typeof event.run_id === 'string' && event.run_id ? event.run_id : undefined

function staleRun({ runs, listed, ended, foreground }: Tasks, event: TaskEvent) {
  const id = event.task_id, run = runId(event)
  // 기록을 다시 열 때 수신한 예전 종료 알림에는 실행 번호가 없을 수 있다.
  // 같은 프로세스에서 번호를 이미 확인했다면 해당 실행을 가리키는 알림만 반영한다.
  if (!run) return !!(foreground.get(id)?.run || runs.get(id) || listed.get(id) || ended.has(id))
  return run < (foreground.get(id)?.run ?? '') || run < (runs.get(id) ?? '') ||
    run < (listed.get(id) ?? '') || run <= (ended.get(id) ?? '')
}

function retire({ runs, listed, ended, foreground }: Tasks, id: string, run?: string) {
  const last = run ?? runs.get(id) ?? listed.get(id) ?? foreground.get(id)?.run
  foreground.delete(id)
  runs.delete(id)
  listed.delete(id)
  if (last && last > (ended.get(id) ?? '')) {
    ended.delete(id)
    ended.set(id, last)
    if (ended.size > 256) ended.delete(ended.keys().next().value!)
  }
}

function update(state: Tasks, event: TaskEvent, patch: Record<string, unknown>, snapshot = false) {
  const { rows, runs, listed, foreground } = state
  const id = event.task_id
  const previous = rows.get(id)
  const run = runId(event)
  const pending = foreground.get(id)
  // 같은 작업을 재개하면 새 run_id를 받는다. 이전 실행의 늦은 알림으로 새 실행을 끝내지 않는다.
  if (staleRun(state, event)) return
  // 전체 목록이 시작 알림보다 먼저 오면 늦은 시작으로 목록의 상태를 덮어쓰지 않는다.
  const known = listed.has(id) && (!run || run === listed.get(id))
  if (!snapshot && known && event.subtype === 'task_started') return
  const status = patch.status
  if (typeof status === 'string' && ENDED.includes(status)) {
    if (previous && status === 'failed') rows.set(id, { ...previous, status })
    else rows.delete(id)
    retire(state, id, run)
    return
  }
  // 구형 CLI가 skip_transcript만 주기도 한다. 감시 작업의 배경 전환도 활동으로 세지 않는다.
  const quiet = patch.ambient === true || patch.skip_transcript === true
  const changed = event.subtype === 'task_updated'
  if (snapshot || quiet || (changed && patch.is_backgrounded === true)) listed.set(id, run ?? runs.get(id) ?? listed.get(id))
  const base = pending ?? previous
  const kind = typeof patch.subagent_type === 'string' ? patch.subagent_type :
    typeof patch.task_type === 'string' ? patch.task_type : base?.kind ?? 'task'
  const description = typeof patch.description === 'string' ? patch.description : base?.description ?? ''
  // 처음에는 전경에서 실행된 작업이 뒤에 배경으로 옮겨지면 변경된 필드만 온다.
  if (quiet || patch.is_backgrounded === false || (pending && changed && patch.is_backgrounded !== true)) {
    if (previous?.status === 'running') rows.delete(id)
    foreground.delete(id)
    if (!quiet) {
      foreground.set(id, { kind, description, run:run ?? pending?.run ?? runs.get(id) })
      if (foreground.size > 256) foreground.delete(foreground.keys().next().value!)
      listed.delete(id)
    }
    runs.delete(id)
    return
  }
  if (changed && previous?.status !== 'running' && (known || patch.is_backgrounded !== true)) return
  foreground.delete(id)
  if (run) runs.set(id, run)
  rows.set(id, { id, description, kind, status: 'running' })
}

export function applyTaskMessage(tasks: Tasks | BgTask[], msg: Record<string, unknown>): BgTask[] {
  const state = Array.isArray(tasks) ? backgroundTasks(tasks) : tasks
  const { rows, listed } = state
  if (msg.subtype === 'background_tasks_changed' && Array.isArray(msg.tasks) && msg.tasks.every(taskEvent) &&
      new Set(msg.tasks.map(t => t.task_id)).size === msg.tasks.length) {
    // SDK의 전체 목록이다. 종료 알림이 생략되거나 작업이 일시 중지되면 여기서 빠진다.
    // 더 오래된 실행을 포함한 목록이라면 빠진 작업까지 종료된 것으로 볼 수 없다.
    if (!msg.tasks.some(t => staleRun(state, t))) {
      const live = new Set(msg.tasks.map(t => t.task_id))
      for (const [id, task] of rows) {
        if (task.status === 'running' && !live.has(id)) {
          rows.delete(id)
          retire(state, id)
        }
      }
      for (const id of listed.keys()) if (!live.has(id)) retire(state, id)
    }
    for (const task of msg.tasks) update(state, task, task, true)
  } else if (taskEvent(msg)) {
    if (msg.subtype === 'task_started') update(state, msg, msg)
    else if (msg.subtype === 'task_notification' && typeof msg.status === 'string' && ENDED.includes(msg.status)) update(state, msg, msg)
    else if (msg.subtype === 'task_updated' && taskFields(msg.patch)) update(state, msg, msg.patch)
  }
  if (rows.size <= KEEP) return [...rows.values()]
  const failures = [...rows.values()].filter(t => t.status === 'failed')
  const running = rows.size - failures.length
  for (const task of failures.slice(0, Math.max(0, failures.length - KEEP))) rows.delete(task.id)
  const show = new Set(failures.slice(Math.max(0, failures.length + running - KEEP)))
  return [...rows.values()].filter(t => t.status === 'running' || show.has(t)).slice(-KEEP)
}
