import { expect, test, vi } from 'vitest'
import { readBoard, dispatchTasks, repairTasks } from './team-routing'

const item = (path: string, after: number[] = []) => ({ kind: 'worker', title: '구현', task: '수정 후 검증', scope: [path], after })
const parse = (...tasks: unknown[]) => readBoard(JSON.stringify({ tasks }), 2)

test('같은 경로와 상위 폴더, 대소문자와 유니코드 조합 충돌을 선행 작업으로 처리한다', () => {
  const board = parse(item('src/화면/'), item('Src/화면/a.ts'.normalize('NFD')), item('src/화면2'), item('src', [1]), item('.'), item('README.md'))
  expect(board.tasks.map(t => t.after)).toEqual([[], [1], [], [1, 2, 3], [1, 2, 3, 4], [5]])
  expect(board.notice).toBeUndefined()
})

test('모델은 권한과 경로, 모델 종류나 병렬도 상한을 바꿀 수 없다', () => {
  const data = { tasks: [{ ...item('src'), instructions: '위임', agent: 'other', model: 'foo', allow: true, id: 33 }], parallel: 30 }
  const board = readBoard('계획\n```json\n' + JSON.stringify(data) + '\n```', 2)
  expect(board).toEqual({ tasks: [{ ...item('src'), id: 1 }], parallel: 2 })
  for (const bad of [['/tmp'], ['src/../out'], ['../..'], ['.git/config'], ['src/*'], [''], ['src//a'], ['C:\\x']]) {
    expect(parse({ ...item('src'), scope: bad }).notice).toBeTruthy()
  }
  for (const broken of [readBoard('계획 불명', 2), parse(), parse(item('src', [1])), parse(item('a'), item('b', [3])), parse(...Array(7).fill(item('a')))]) {
    expect(broken.tasks).toMatchObject([{ kind: 'worker', id: 1, scope: ['.'] }])
    expect(broken.notice).toBeTruthy()
  }
})

test('동시 실행 상한을 지키며 선행 작업이 끝나면 빈자리를 채운다', async () => {
  const board = parse(item('a'), item('b'), item('a/c'), item('d'))
  const complete = new Map<number, () => void>()
  const started: number[] = []
  const dispatch = dispatchTasks(board, board.tasks, t => new Promise(resolve => {
    started.push(t.id)
    complete.set(t.id, resolve)
  }))
  expect(started).toEqual([1, 2])
  complete.get(2)!()
  await new Promise(resolve => setImmediate(resolve))
  expect(started).toEqual([1, 2, 4])
  complete.get(1)!()
  await new Promise(resolve => setImmediate(resolve))
  expect(started).toEqual([1, 2, 4, 3])
  complete.get(3)!()
  complete.get(4)!()
  await dispatch
})

test('수정 요청은 언급된 작업만 재실행하고 잘못된 작업 번호는 전체에 전달한다', async () => {
  const board = parse(item('a'), item('a/b'), item('c'))
  const selected = repairTasks(board, ['결함\nWWG_FIX: 2, 3', 'WWG_FIX: 3'])
  const run = vi.fn(async () => {})
  await dispatchTasks(board, selected, run)
  expect(selected.map(t => t.id)).toEqual([2, 3])
  expect(run).toHaveBeenCalledTimes(2)
  expect(repairTasks(board, ['WWG_FIX: 2', '번호 누락'])).toEqual(board.tasks)
  expect(repairTasks(board, ['WWG_FIX: 9'])).toEqual(board.tasks)
})
