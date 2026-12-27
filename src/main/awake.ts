import type { SessionView, WwgEvent } from '../shared/types'
import type { SleepMode } from '../shared/multi'

type Power = {
  start: (type: 'prevent-app-suspension' | 'prevent-display-sleep') => number
  stop: (id: number) => boolean
  isStarted: (id: number) => boolean
}

// 마지막 하위 작업이 사라지면 subagents 값이 undefined여도 잠금을 다시 계산한다.
export function affectsWakeGuard(event: WwgEvent) {
  return event.type === 'gone' || event.type === 'opened' ||
    (event.type === 'patch' && ('state' in event.patch || 'tasks' in event.patch || 'subagents' in event.patch))
}

// 승인·질문만 기다릴 때는 절전 가능. 별도로 실행 중인 하위 작업은 포함한다.
export function working(view: Pick<SessionView, 'state' | 'tasks' | 'subagents'>) {
  return view.state === 'running' || (view.state !== 'error' &&
    (view.tasks.some(task => task.status === 'running') || !!view.subagents?.some(child => child.state === 'running')))
}

export function createWakeGuard(power: Power, changed: (mode: SleepMode) => void) {
  let lock: { id: number; mode: SleepMode } | null = null
  function mode(): SleepMode {
    return lock && power.isStarted(lock.id) ? lock.mode : 'off'
  }
  function update(active: boolean, setting: SleepMode = 'system') {
    const next = active ? setting : 'off'
    if (lock && next === lock.mode && power.isStarted(lock.id)) return
    if (!lock && next === 'off') return
    if (lock) {
      power.stop(lock.id)
      lock = null
    }
    if (next !== 'off') {
      const id = power.start(next === 'display' ? 'prevent-display-sleep' : 'prevent-app-suspension')
      lock = { id, mode: next }
    }
    changed(mode())
  }
  return { mode, update }
}
