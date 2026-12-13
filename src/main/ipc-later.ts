import type { SessionManager } from './sessions'
import { isScheduleInput, type Scheduler } from './schedules'
import { removeWorktree, type Git, type WorktreeStore } from './worktrees'

export const BUSY_WORKTREE = '이 워크트리에서 도는 세션이 있습니다. 먼저 중단하거나 답한 뒤에 지우세요.'

function bad(): never {
  throw new Error('잘못된 요청')
}
const str = (v: unknown): string => (typeof v === 'string' ? v : bad())

// 워크트리 정리와 예약 실행의 채널. 화면에서 온 값은 믿지 않는다
export function registerLaterIpc(deps: {
  handle: (channel: string, fn: (...args: unknown[]) => unknown) => void
  manager: Pick<SessionManager, 'worktreeOf' | 'busyIn' | 'dropWorktree'>
  worktrees: Pick<WorktreeStore, 'find' | 'remove'>
  scheduler: Pick<Scheduler, 'all' | 'add' | 'remove' | 'setEnabled' | 'runNow'>
  agents: string[]
  getWorkspaces: () => string[]
  git: Git
  confirm: (message: string) => Promise<boolean>
}): void {
  const on = (name: string, fn: (...args: unknown[]) => Promise<unknown>) => deps.handle(`wwg:${name}`, fn)

  on('removeWorktree', async (key) => {
    const ref = deps.manager.worktreeOf(str(key)) ?? bad()
    const rec = deps.worktrees.find(ref.path) ?? bad() // WWG가 만든 워크트리만 지운다
    if (deps.manager.busyIn(rec.path)) throw new Error(BUSY_WORKTREE)
    const result = await removeWorktree(rec, { git: deps.git, confirm: deps.confirm, beforeRemove: () => deps.manager.dropWorktree(rec.path) })
    if (result !== null) deps.worktrees.remove(rec.path)
    return result
  })

  on('schedules', async () => deps.scheduler.all())
  on('addSchedule', async (input) => {
    if (!isScheduleInput(input, deps.agents) || !deps.getWorkspaces().includes(input.workspace)) bad()
    return deps.scheduler.add(input)
  })
  on('removeSchedule', async (id) => deps.scheduler.remove(str(id)))
  on('setScheduleEnabled', async (id, enabled) => deps.scheduler.setEnabled(str(id), typeof enabled === 'boolean' ? enabled : bad()))
  on('runScheduleNow', async (id) => deps.scheduler.runNow(str(id)))
}
