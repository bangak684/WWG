import { expect, test } from 'vitest'
import { applyTaskMessage, backgroundTasks } from './tasks'

test('시작, 변경, 종료 알림을 차례로 반영한다', () => {
  let tasks = applyTaskMessage([], { subtype: 'task_started', task_id: 'k1', description: '코드 탐색', subagent_type: 'Explore' })
  expect(tasks).toEqual([{ id: 'k1', description: '코드 탐색', kind: 'Explore', status: 'running' }])
  tasks = applyTaskMessage(tasks, { subtype: 'background_tasks_changed', tasks: [
    { task_id: 'k1', description: '코드 탐색', subagent_type: 'Explore' },
    { task_id: 'k2', task_type: 'local_bash', description: 'npm test' },
  ] })
  expect(tasks.map(t => t.id)).toEqual(['k1', 'k2'])
  expect(tasks[1].kind).toBe('local_bash')
  tasks = applyTaskMessage(tasks, { subtype: 'task_notification', task_id: 'k1', status: 'failed' })
  expect(tasks[0].status).toBe('failed')
})

test('전체 목록에서 빠지거나 ambient로 바뀐 작업은 종료 알림 없이 사라지고, 실패 이력은 남는다', () => {
  const snapshot = (tasks: unknown[]) => ({ subtype: 'background_tasks_changed', tasks })
  let tasks = applyTaskMessage([], snapshot([{ task_id:'a' }, { task_id:'b' }, { task_id:'c' }]))
  tasks = applyTaskMessage(tasks, { subtype:'task_notification', task_id:'c', status:'failed' })
  expect(applyTaskMessage(tasks, snapshot([null]))).toEqual(tasks)
  expect(applyTaskMessage(tasks, snapshot([{ task_id:' ' }]))).toEqual(tasks)
  tasks = applyTaskMessage(tasks, snapshot([{ task_id:'a', ambient:true }, { task_id:'new' }]))
  expect(tasks.map(t => [t.id,t.status])).toEqual([['c','failed'], ['new','running']])
  expect(applyTaskMessage(tasks, snapshot([])).map(t => t.id)).toEqual(['c'])
})

test('포그라운드 작업과 잘못된 id는 대기열을 막지 않고, 중지와 실패 패치를 반영한다', () => {
  const start = { subtype:'task_started', task_id:'one' }
  expect(applyTaskMessage([], { ...start, is_backgrounded:false })).toEqual([])
  expect(applyTaskMessage([], { ...start, task_id:'  ' })).toEqual([])
  const running = applyTaskMessage([], start)
  for (const status of ['paused','killed','completed']) {
    expect(applyTaskMessage(running, { subtype:'task_updated', task_id:'one', patch:{ status } })).toEqual([])
  }
  expect(applyTaskMessage(running, { subtype:'task_updated', task_id:'one', patch:{ status:'failed' } })[0].status).toBe('failed')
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

test('전체 목록이 먼저 오면 같은 실행의 늦은 시작으로 앞선 상태를 되돌리지 않는다', () => {
  const state = backgroundTasks()
  const item = { task_id:'one', run_id:'001', description:'백그라운드' }
  const level = (tasks: unknown[]) => applyTaskMessage(state, { subtype:'background_tasks_changed', tasks })
  const start = (extra = {}) => applyTaskMessage(state, { ...item, subtype:'task_started', ...extra })
  expect(level([item])).toHaveLength(1)
  expect(start({ is_backgrounded:false })).toHaveLength(1)
  expect(level([{ ...item, ambient:true }])).toEqual([])
  expect(start()).toEqual([])
  expect(level([item])).toHaveLength(1)
  expect(level([])).toEqual([])
  expect(start()).toEqual([])
  expect(start({ run_id:'002' })).toHaveLength(1)
})

test('시작 후 목록에서 끝난 실행을 늦은 시작과 패치가 되살리지 않는다', () => {
  const state = backgroundTasks()
  const task = { task_id:'build', run_id:'first' }
  const start = { subtype:'task_started', ...task }
  expect(applyTaskMessage(state, start)).toHaveLength(1)
  expect(applyTaskMessage(state, { subtype:'background_tasks_changed', tasks:[] })).toEqual([])
  expect(applyTaskMessage(state, start)).toEqual([])
  expect(applyTaskMessage(state, { subtype:'task_updated', ...task, patch:{ is_backgrounded:true } })).toEqual([])
  expect(applyTaskMessage(state, { ...start, run_id:'next' })).toHaveLength(1)
})

test('낮은 실행 번호의 뒤늦은 전체 목록은 최신 ambient 작업 상태를 되돌리지 않는다', () => {
  const state = backgroundTasks()
  const item = { task_id:'하위', run_id:'002' }
  const snapshot = (task:unknown) => applyTaskMessage(state,{ subtype:'background_tasks_changed', tasks:[task] })
  expect(snapshot({ ...item, ambient:true })).toEqual([])
  expect(snapshot({ ...item, run_id:'001' })).toEqual([])
  expect(applyTaskMessage(state,{ ...item, subtype:'task_started' })).toEqual([])
  expect(snapshot({ ...item, run_id:'003' })).toHaveLength(1)
})

test('이전 실행을 가리키는 전체 목록에서 빠졌다는 이유로 동시 작업을 끝내지 않는다', () => {
  const state = backgroundTasks()
  const snapshot = (tasks: unknown[]) => applyTaskMessage(state,{ subtype:'background_tasks_changed', tasks })
  const watcher = { task_id:'watch', run_id:'002', ambient:true }
  const active = { task_id:'job', run_id:'002' }
  const running = snapshot([watcher,active])
  expect(running).toMatchObject([{ id:'job', status:'running' }])
  expect(snapshot([{ ...watcher, run_id:'001', ambient:false }])).toEqual(running)
  expect(snapshot([watcher])).toEqual([])
})

test('실행 번호가 붙은 작업을 번호 없는 예전 종료나 목록으로 끝내거나 되살리지 않는다', () => {
  const state = backgroundTasks()
  const task = { task_id:'job', run_id:'002' }
  const old = { task_id:'job' }
  const snapshot = (tasks: unknown[]) => applyTaskMessage(state,{ subtype:'background_tasks_changed', tasks })
  const running = snapshot([task,{task_id:'other'}])
  expect(applyTaskMessage(state,{ ...old, subtype:'task_notification', reason:'unfinished_at_resume', status:'stopped' })).toEqual(running)
  expect(applyTaskMessage(state,{ ...old, subtype:'task_updated', patch:{status:'failed'} })).toEqual(running)
  expect(snapshot([{...old, ambient:true}])).toEqual(running)
  expect(snapshot([])).toEqual([])
  expect(applyTaskMessage(state,{ ...old, subtype:'task_started' })).toEqual([])
  expect(applyTaskMessage(state,{ ...old, subtype:'task_started',run_id:'003' })).toHaveLength(1)
})

test('손상된 패치로 현재 작업을 종료하거나 동시 작업을 제거하지 않는다', () => {
  const state = backgroundTasks()
  const one = { task_id:'job', run_id:'001' }
  const snapshot = (tasks: unknown[]) => applyTaskMessage(state,{ subtype:'background_tasks_changed', tasks })
  const running = snapshot([one, { task_id:'other' }])
  expect(applyTaskMessage(state,{ ...one, subtype:'task_updated', patch:{ status:'failed',is_backgrounded:'false' } })).toEqual(running)
  expect(applyTaskMessage(state,{ ...one, subtype:'task_updated', patch:{ status:'unknown',is_backgrounded:false } })).toEqual(running)
  expect(snapshot([{ ...one,status:1 }])).toEqual(running)
  expect(snapshot([{ ...one,status:'invalid' }])).toEqual(running)
  expect(snapshot([{ ...one,description:{ text:'잘못된 값' } }])).toEqual(running)
  expect(snapshot([])).toEqual([])
})

test('예전 CLI가 skip_transcript만 보낸 감시 작업은 활성으로 세지 않는다', () => {
  const state = backgroundTasks()
  const cmd = { task_id:'watch', run_id:'001' }
  expect(applyTaskMessage(state,{ ...cmd, subtype:'task_started', skip_transcript:true })).toEqual([])
  expect(applyTaskMessage(state,{ ...cmd, subtype:'task_updated', patch:{ is_backgrounded:true } })).toEqual([])
  expect(applyTaskMessage(state,{ subtype:'background_tasks_changed', tasks:[] })).toEqual([])
})

test('늦은 시작 또는 예전 실행의 전환 신호가 현재 배경 작업을 바꾸지 않는다', () => {
  const state = backgroundTasks()
  const task = { task_id:'cmd', run_id:'002' }
  const begin = { ...task, subtype:'task_started', is_backgrounded:false, description:'형식 검사', task_type:'local_bash' }
  expect(applyTaskMessage(state,begin)).toEqual([])
  const move = { ...task, subtype:'task_updated', patch:{ is_backgrounded:true } }
  expect(applyTaskMessage(state,{ ...move, run_id:'001' })).toEqual([])
  expect(applyTaskMessage(state,{ ...move, patch:{ description:'최종 검사' } })).toEqual([])
  // 포그라운드 작업은 전체 배경 목록에서 빠져 있다가 나중에 전환될 수 있다.
  expect(applyTaskMessage(state,{ subtype:'background_tasks_changed', tasks:[] })).toEqual([])
  const running = [{ id:'cmd', kind:'local_bash', description:'최종 검사', status:'running' }]
  expect(applyTaskMessage(state,move)).toEqual(running)
  expect(applyTaskMessage(state,begin)).toEqual(running)
  expect(applyTaskMessage(state,{ ...task, subtype:'task_notification', status:'completed' })).toEqual([])
  expect(applyTaskMessage(state,move)).toEqual([])
})

test('손상된 전체 목록이나 종료 알림은 정상 작업을 누락시키지 않는다', () => {
  const state = backgroundTasks()
  const snapshot = (tasks: unknown[]) => applyTaskMessage(state,{ subtype:'background_tasks_changed', tasks })
  const task = { task_id:'one', run_id:'001' }
  const running = snapshot([task,{ task_id:'two', run_id:'001' }])
  for (const invalid of [[task,task],[{ ...task, run_id:1 }],[{ ...task, ambient:'true' }],[{ ...task, is_backgrounded:null }]]) {
    expect(snapshot(invalid)).toEqual(running)
  }
  expect(applyTaskMessage(state,{ ...task, run_id:[], subtype:'task_notification', status:'completed' })).toEqual(running)
  expect(snapshot([])).toEqual([])
})

test('최근 20개만 남긴다', () => {
  let tasks = [] as ReturnType<typeof applyTaskMessage>
  for (let i = 0; i < 25; i++) tasks = applyTaskMessage(tasks, { subtype: 'task_started', task_id: `k${i}`, description: `${i}` })
  expect(tasks).toHaveLength(20)
  expect(tasks[0].id).toBe('k5')
})
