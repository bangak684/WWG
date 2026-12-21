import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

test('같은 시점에 한 작업이 성공하고 동료가 실패하면 빈자리에서 대기 작업을 시작하지 않는다', async () => {
  const board = parse(item('a'), item('b'), item('c'))
  const started: number[] = []
  await expect(dispatchTasks(board, board.tasks, async task => {
    started.push(task.id)
    if (task.id === 2) throw new Error('동료 실패')
  })).rejects.toThrow('동료 실패')
  expect(started).toEqual([1, 2])
})

test('읽기 전용 조사에서 겹치는 범위는 병렬로 읽고 명시한 선행 관계만 지킨다', () => {
  const board = readBoard(JSON.stringify({ tasks:[item('.'),item('.'),item('src',[2])] }), 2, true)
  expect(board.inspect).toBe(true)
  expect(readBoard('잘못된 형태', 2, true)).toMatchObject({ inspect:true, tasks:[], notice:expect.any(String) })
  expect(board.tasks.map(task => task.after)).toEqual([[],[],[2]])
})

test('CLI가 돌려준 현재 작업 폴더는 프로젝트 기준으로 환산하고 충돌 순서를 유지한다', () => {
  const cwd = '/Users/test/작업 폴더'
  const parseHere = (...paths: string[]) => readBoard(JSON.stringify({ tasks:paths.map(p => item(p)) }),3,false,cwd)
  const board = parseHere(cwd + '/src/ui.ts','./src',cwd + '/other.ts',cwd)
  expect(board.notice).toBeUndefined()
  expect(board.tasks.map(t => t.scope)).toEqual([['src/ui.ts'],['src'],['other.ts'],['.']])
  expect(board.tasks.map(t => t.after)).toEqual([[],[1],[],[1,2,3]])
  for (const path of [cwd + '-copy/src',cwd + '/..',cwd + '/a/../b',cwd + '/.git/config',
    cwd + '//external',cwd + '/foo//src','/Users/test','/private/tmp','./../escape','//tmp/file']) {
    expect(parseHere(path).notice,path).toBeTruthy()
  }
  expect(readBoard(JSON.stringify({ tasks:[item('/tmp')] }),2,false,'/').notice).toBeTruthy()
})

test('지금 연 폴더의 실제 경로와 별칭은 같은 범위다. 다른 링크의 경로는 임의로 해석하지 않는다',() => {
  const temp = mkdtempSync(join(tmpdir(),'wwg-folder-alias-'))
  try {
    const root = join(temp,'workspace')
    const alias = join(temp,'alias')
    const other = join(temp,'other')
    mkdirSync(root)
    symlinkSync(root,alias,'dir')
    symlinkSync(root,other,'dir')
    const canonical = realpathSync(root)
    const parseFrom = (paths:string[]) => readBoard(JSON.stringify({ tasks:paths.map(p => item(p)) }),2,false,alias)
    const board = parseFrom([alias + '/src',canonical + '/src/page',canonical])
    expect(board.tasks.map(t => t.scope)).toEqual([['src'],['src/page'],['.']])
    expect(board.tasks[1].after).toEqual([1])
    expect(parseFrom([other + '/src']).notice).toBeTruthy()
    expect(parseFrom([canonical + '/../src']).notice).toBeTruthy()
  } finally { rmSync(temp,{ recursive:true,force:true }) }
})

test('리드가 내부 태그, 배정 번호나 예시를 그대로 복사하면 작업을 수락하지 않는다', () => {
  expect(parse({...item('wwg-library'),title:'wwg-library'}).notice).toBeTruthy()
  expect(parse({...item('src'),task:'<wwg-library> 내용을 확인'}).notice).toBeTruthy()
  expect(parse({...item('src'),task:'WWG_TEAM_abcdef0123456789'}).notice).toBeTruthy()
  expect(parse({...item('src'),title:'작업명',task:'목표와 검증 기준'}).notice).toBeTruthy()
  expect(parse(item('src/wwg-library.ts')).notice).toBeUndefined()
})
