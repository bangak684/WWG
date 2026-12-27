import { expect, test, vi } from 'vitest'
import { affectsWakeGuard, createWakeGuard, working } from './awake'
import type { SessionState } from '../shared/types'

function setup() {
  const ids = new Set<number>()
  let i = 0
  const start = vi.fn(() => { ids.add(i); return i++ })
  const stop = vi.fn((id: number) => ids.delete(id))
  const changed = vi.fn()
  const guard = createWakeGuard({ start, stop, isStarted: (id) => ids.has(id) }, changed)
  const states = (...list: SessionState[]) => guard.update(list.some((state) => working({ state, tasks: [] })))
  return { guard, states, ids, start, stop, changed }
}

test('승인만 기다리면 잠자기를 허용하고 다른 세션이 실행 중이면 하나의 잠금만 유지한다', () => {
  const { guard, states, start, stop, changed } = setup()
  states('requires_action', 'idle')
  expect(start).not.toHaveBeenCalled()
  states('running', 'running')
  states('requires_action', 'running')
  states('running', 'error')
  expect(start).toHaveBeenCalledExactlyOnceWith('prevent-app-suspension')
  expect(stop).not.toHaveBeenCalled()
  states('requires_action', 'requires_action')
  expect(stop).toHaveBeenCalledWith(0)
  expect(guard.mode()).toBe('off')
  states('running')
  states('idle')
  expect(changed.mock.calls.flat()).toEqual(['system', 'off', 'system', 'off'])
})

test('진행 중인 하위 작업은 유지하고 실패·종료된 작업은 제외한다', () => {
  const task = { id: 'x', description: '검사', kind: 'agent', status: 'running' as const }
  expect(working({ state: 'requires_action', tasks: [task] })).toBe(true)
  expect(working({ state: 'idle', tasks: [task] })).toBe(true)
  expect(working({ state: 'error', tasks: [task] })).toBe(false)
  expect(working({ state: 'requires_action', tasks: [{ ...task, status: 'failed' }] })).toBe(false)
})

test('하위 작업만 바뀐 패치와 마지막 요약이 제거되는 순간에도 절전 방지를 다시 계산한다', () => {
  const { guard, start, stop } = setup()
  const child = { key:'tool:1', state:'running' as const, sessionId:null, title:'검사', agent:'fake', startedAt:1 }
  for (const subagents of [[child], undefined]) {
    const event = { type:'patch' as const, key:'parent', patch:{subagents} }
    if (affectsWakeGuard(event)) guard.update(working({state:'idle', tasks:[], subagents}))
  }
  expect(start).toHaveBeenCalledOnce()
  expect(stop).toHaveBeenCalledOnce()
  expect(guard.mode()).toBe('off')
  expect(affectsWakeGuard({type:'patch',key:'parent',patch:{ title:'새 제목' }})).toBe(false)
})

test('화면 포함·끄기·앱 종료 시 이전 잠금을 남기지 않는다', () => {
  const { guard, ids, start } = setup()
  guard.update(true)
  guard.update(true, 'display')
  expect(start).toHaveBeenLastCalledWith('prevent-display-sleep')
  expect(ids.size).toBe(1)
  guard.update(true, 'off')
  expect(ids.size).toBe(0)
  guard.update(true)
  guard.update(false)
  guard.update(false)
  expect(ids.size).toBe(0)
})
