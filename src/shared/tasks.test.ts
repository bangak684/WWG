import { expect, test } from 'vitest'
import { applyTaskMessage } from './tasks'

test('시작, 변경, 종료 알림을 차례로 반영한다', () => {
  let tasks = applyTaskMessage([], { subtype: 'task_started', task_id: 'k1', description: '코드 탐색', subagent_type: 'Explore' })
  expect(tasks).toEqual([{ id: 'k1', description: '코드 탐색', kind: 'Explore', status: 'running' }])
  tasks = applyTaskMessage(tasks, { subtype: 'background_tasks_changed', tasks: [{ task_id: 'k2', task_type: 'local_bash', description: 'npm test' }] })
  expect(tasks.map(t => t.id)).toEqual(['k1', 'k2'])
  expect(tasks[1].kind).toBe('local_bash')
  tasks = applyTaskMessage(tasks, { subtype: 'task_notification', task_id: 'k1', status: 'failed' })
  expect(tasks[0].status).toBe('failed')
})

test('잘 끝났거나 멈춘 작업은 목록에서 바로 빼고, 실패한 작업만 남긴다', () => {
  let tasks = ['k1', 'k2', 'k3'].reduce((list, id) => applyTaskMessage(list, { subtype: 'task_started', task_id: id, description: id }), [] as ReturnType<typeof applyTaskMessage>)
  tasks = applyTaskMessage(tasks, { subtype: 'task_notification', task_id: 'k1', status: 'completed' })
  tasks = applyTaskMessage(tasks, { subtype: 'task_notification', task_id: 'k2', status: 'stopped' })
  expect(tasks.map((t) => [t.id, t.status])).toEqual([['k3', 'running']])
  tasks = applyTaskMessage(tasks, { subtype: 'task_notification', task_id: 'k3', status: 'failed' })
  expect(tasks.map((t) => [t.id, t.status])).toEqual([['k3', 'failed']])
})

test('ambient 작업, 모르는 id의 알림, 다른 메시지는 무시한다', () => {
  expect(applyTaskMessage([], { subtype: 'task_started', task_id: 'k1', description: 'x', ambient: true })).toEqual([])
  expect(applyTaskMessage([], { subtype: 'task_notification', task_id: '없음', status: 'completed' })).toEqual([])
  expect(applyTaskMessage([], { subtype: 'init' })).toEqual([])
})

test('최근 20개만 남긴다', () => {
  let tasks = [] as ReturnType<typeof applyTaskMessage>
  for (let i = 0; i < 25; i++) tasks = applyTaskMessage(tasks, { subtype: 'task_started', task_id: `k${i}`, description: `${i}` })
  expect(tasks).toHaveLength(20)
  expect(tasks[0].id).toBe('k5')
})
