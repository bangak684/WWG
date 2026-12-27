import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import type { Schedule, ScheduleInput } from '../shared/types'
import { isScheduleInput, MISSED_ONCE, MISSED_REPEAT, PAST_TIME, Scheduler, SKIPPED_BUSY, SKIPPED_WORKSPACE, STARTED } from './schedules'

const folders: string[] = []
afterEach(() => { for (const path of folders.splice(0)) rmSync(path, { recursive:true,force:true }) })
function testFile() {
  const root = mkdtempSync(join(tmpdir(), 'wwg-sch-'))
  folders.push(root)
  return join(root, 'schedules.json')
}
const T0 = new Date(2026, 11, 13, 8, 0).getTime()
const MIN = 60_000
const daily: ScheduleInput = { workspace: '/a', agent: 'claude', prompt: '어제 커밋을 정리해줘', repeat: { kind: 'daily', time: '09:00' }, worktree: false }

function setup(over: { file?: string; workspaces?: string[]; fail?: boolean } = {}) {
  let now = T0
  const file = over.file ?? testFile()
  const active = new Set<string>()
  let n = 0
  const fire = vi.fn(async (_s: Schedule) => {
    if (over.fail) throw new Error('폴더가 없습니다')
    const key = `new:${++n}`
    active.add(key)
    return key
  })
  const emit = vi.fn()
  const reportFailure = vi.fn()
  const scheduler = new Scheduler({ file, reportFailure, agents: ['claude', 'omp'], now: () => now, workspaces: () => over.workspaces ?? ['/a'], fire, isActive: (k) => active.has(k), emit })
  return { scheduler, fire, emit, reportFailure, file, active, at: (t: number) => { now = t } }
}

test('입력 검사: 등록된 에이전트, 빈 요청 거절, 반복 모양과 범위', () => {
  const agents = ['claude']
  expect(isScheduleInput(daily, agents)).toBe(true)
  expect(isScheduleInput({ ...daily, agent: 'sh' }, agents)).toBe(false)
  expect(isScheduleInput({ ...daily, prompt: '  ' }, agents)).toBe(false)
  expect(isScheduleInput({ ...daily, worktree: 'yes' }, agents)).toBe(false)
  expect(isScheduleInput({ ...daily, repeat: { kind: 'daily', time: '24:00' } }, agents)).toBe(false)
  expect(isScheduleInput({ ...daily, repeat: { kind: 'interval', minutes: 1 } }, agents)).toBe(false)
  expect(isScheduleInput({ ...daily, repeat: { kind: 'interval', minutes: 30 } }, agents)).toBe(true)
  expect(isScheduleInput({ ...daily, repeat: { kind: 'once', at: Number.NaN } }, agents)).toBe(false)
  expect(isScheduleInput({ ...daily, repeat: { kind: 'cron', expr: '* * * * *' } }, agents)).toBe(false)
})

test('정해진 시각이 되면 새 세션을 열고, 다음 시각을 정해 파일에 적는다', async () => {
  const { scheduler, fire, emit, file, at } = setup()
  const [s] = scheduler.add(daily)
  expect(s.nextRun).toBe(T0 + 60 * MIN)
  at(T0 + 59 * MIN)
  await scheduler.tick()
  expect(fire).not.toHaveBeenCalled()
  at(T0 + 60 * MIN + 10_000)
  await scheduler.tick()
  expect(fire).toHaveBeenCalledOnce()
  const after = scheduler.all()[0]
  expect(after).toMatchObject({ lastRun: T0 + 60 * MIN + 10_000, lastResult: STARTED, enabled: true, nextRun: T0 + 25 * 60 * MIN })
  expect(JSON.parse(readFileSync(file, 'utf8')).schedules[0].nextRun).toBe(after.nextRun)
  expect(emit).toHaveBeenLastCalledWith(scheduler.all())
})

test('지난 실행이 아직 돌면 이번 실행은 건너뛴다', async () => {
  const { scheduler, fire, active, at } = setup()
  scheduler.add({ ...daily, repeat: { kind: 'interval', minutes: 30 } })
  at(T0 + 30 * MIN)
  await scheduler.tick()
  at(T0 + 60 * MIN)
  await scheduler.tick()
  expect(fire).toHaveBeenCalledOnce()
  expect(scheduler.all()[0].lastResult).toBe(SKIPPED_BUSY)
  expect(scheduler.all()[0].nextRun).toBe(T0 + 90 * MIN)
  active.clear()
  at(T0 + 90 * MIN)
  await scheduler.tick()
  expect(fire).toHaveBeenCalledTimes(2)
})

test('한 번 예약은 돌고 나면 꺼지고, 지난 시각으로는 만들 수 없다', async () => {
  const { scheduler, at } = setup()
  expect(() => scheduler.add({ ...daily, repeat: { kind: 'once', at: T0 - MIN } })).toThrow(PAST_TIME)
  scheduler.add({ ...daily, repeat: { kind: 'once', at: T0 + 5 * MIN } })
  at(T0 + 5 * MIN)
  await scheduler.tick()
  expect(scheduler.all()[0]).toMatchObject({ enabled: false, nextRun: null, lastResult: STARTED })
  expect(() => scheduler.setEnabled(scheduler.all()[0].id, true)).toThrow(PAST_TIME)
})

test('폴더를 목록에서 뺐거나 열기에 실패하면 결과에 남긴다', async () => {
  const gone = setup({ workspaces: [] })
  gone.scheduler.add(daily)
  gone.at(T0 + 60 * MIN)
  await gone.scheduler.tick()
  expect(gone.fire).not.toHaveBeenCalled()
  expect(gone.scheduler.all()[0].lastResult).toBe(SKIPPED_WORKSPACE)

  const failing = setup({ fail: true })
  failing.scheduler.add(daily)
  failing.at(T0 + 60 * MIN)
  await failing.scheduler.tick()
  expect(failing.scheduler.all()[0]).toMatchObject({ lastResult: '실패: 폴더가 없습니다', enabled: true })
})

test('끄면 돌지 않고, 켜면 지금부터 다음 시각을 다시 정한다', async () => {
  const { scheduler, fire, at } = setup()
  const id = scheduler.add(daily)[0].id
  scheduler.setEnabled(id, false)
  at(T0 + 61 * MIN)
  await scheduler.tick()
  expect(fire).not.toHaveBeenCalled()
  expect(scheduler.setEnabled(id, true)[0].nextRun).toBe(T0 + 25 * 60 * MIN)
})

test('지금 실행은 다음 예정 시각을 바꾸지 않는다', async () => {
  const { scheduler, fire } = setup()
  const id = scheduler.add(daily)[0].id
  await scheduler.runNow(id)
  expect(fire).toHaveBeenCalledOnce()
  expect(scheduler.all()[0]).toMatchObject({ nextRun: T0 + 60 * MIN, lastRun: T0, lastResult: STARTED })
  expect(() => scheduler.remove('없는-id')).toThrow()
  expect(scheduler.remove(id)).toEqual([])
})

test('앱이 꺼져 있던 동안의 실행은 몰아서 하지 않는다', () => {
  const file = testFile()
  const base = { ...daily, enabled: true, lastRun: null, lastResult: null }
  writeFileSync(file, JSON.stringify({ schedules: [
    { ...base, id: 'd', nextRun: T0 - 24 * 60 * MIN },
    { ...base, id: 'o', repeat: { kind: 'once', at: T0 - MIN }, nextRun: T0 - MIN },
    { ...base, id: 'f', nextRun: T0 + 60 * MIN },
    { ...base, id: 'bad', agent: '없는-에이전트', nextRun: T0 },
    '깨진 항목',
  ] }))
  const { scheduler, fire } = setup({ file })
  scheduler.load()
  expect(fire).not.toHaveBeenCalled()
  expect(scheduler.all().map((s) => [s.id, s.enabled, s.nextRun, s.lastResult])).toEqual([
    ['d', true, T0 + 60 * MIN, MISSED_REPEAT],
    ['o', false, null, MISSED_ONCE],
    ['f', true, T0 + 60 * MIN, null],
  ])
})

test('CLI를 지워도 예약과 요청 내용은 남고 자동 실행만 중지된다',()=>{
  const {scheduler,file} = setup()
  scheduler.add({...daily,agent:'omp'})
  scheduler.add(daily)
  scheduler.pauseAgent('omp')
  expect(scheduler.all().map(s=>s.enabled)).toEqual([false,true])
  const saved = JSON.parse(readFileSync(file,'utf8'))
  saved.schedules[0].agent='former-cli'
  saved.schedules[0].enabled=true
  writeFileSync(file,JSON.stringify(saved))
  const loaded=setup({file})
  loaded.scheduler.load()
  expect(loaded.scheduler.all()[0]).toMatchObject({agent:'former-cli', prompt:daily.prompt, enabled:false, nextRun:null})
  expect(loaded.scheduler.all()[1].enabled).toBe(true)
  expect(loaded.fire).not.toHaveBeenCalled()
})

function pendingFire() {
  const f = setup()
  const [first] = f.scheduler.add(daily)
  f.at(T0 + 60 * MIN)
  let release!: () => void
  f.fire.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve('first') }))
  return { ...f, first, finish: () => release() }
}

test.each(['manual', 'timer'])('세션을 여는 동안 같은 요청의 지금 실행과 정시 실행이 겹쳐도 한 번만 시작한다 · %s', async origin => {
  const { scheduler, first, fire, finish } = pendingFire()
  const launch = () => scheduler.runNow(first.id)
  const pending = origin === 'manual' ? [launch(),scheduler.tick(),launch()] : [scheduler.tick(),launch(),launch()]
  finish()
  await Promise.all(pending)
  expect(fire).toHaveBeenCalledOnce()
  expect(scheduler.all()[0]).toMatchObject({ nextRun:T0 + 25 * 60 * MIN, lastResult:STARTED })
})

test.each(['stop','disable','remove','pauseAgent'])('앞 실행을 기다리다 종료·해제한 다른 하네스 작업은 시작하지 않는다 · %s', async action => {
  const { scheduler, fire, finish, at } = pendingFire()
  at(T0)
  const second = scheduler.add({...daily,agent:'omp'})[1]
  at(T0 + 60 * MIN)
  const pending = scheduler.tick()
  if (action === 'stop') scheduler.stop()
  if (action === 'disable') scheduler.setEnabled(second.id,false)
  if (action === 'remove') scheduler.remove(second.id)
  if (action === 'pauseAgent') scheduler.pauseAgent('omp')
  finish()
  await pending
  expect(fire).toHaveBeenCalledOnce()
  if (action === 'disable' || action === 'pauseAgent') expect(scheduler.all()[1]).toMatchObject({ enabled:false,nextRun:null })
})

test.each(['manual','timer'])('시작 결과가 뒤늦게 도착해도 사용자가 끈 설정과 다음 실행 시각을 되돌리지 않는다 · %s', async origin => {
  const { scheduler, first, finish, file } = pendingFire()
  const pending = origin === 'manual' ? scheduler.runNow(first.id) : scheduler.tick()
  scheduler.pauseAgent(first.agent)
  finish()
  await pending
  const expected = { enabled:false,nextRun:null,lastResult:expect.stringContaining('제거') }
  expect(scheduler.all()[0]).toMatchObject(expected)
  expect(JSON.parse(readFileSync(file,'utf8')).schedules[0]).toMatchObject(expected)
})

test('하네스 시작 오류의 인증값은 예약 목록, 저장 파일과 이벤트에 노출하지 않는다', async () => {
  const { scheduler, fire, file, emit } = setup()
  const [s] = scheduler.add(daily)
  fire.mockRejectedValueOnce(new Error('네트워크 오류 GITHUB_TOKEN=private-value'))
  await scheduler.runNow(s.id)
  expect(scheduler.all()[0].lastResult).toContain('네트워크 오류')
  expect(readFileSync(file,'utf8')).not.toContain('private-value')
  expect(JSON.stringify(emit.mock.calls)).not.toContain('private-value')
})

test.each(['문법 오류','잘못된 형식','중복 id'])('읽지 못한 예약 파일을 시작이나 등록으로 덮어쓰지 않고 복구 후 다시 읽는다 · %s', async kind => {
  const { scheduler, file, fire, at } = setup()
  const item = { ...daily, id:'same', enabled:true, nextRun:T0 + 60 * MIN }
  const body = kind === '문법 오류' ? '{"schedules":[' : kind === '잘못된 형식' ? '{"schedules":{}}' :
    JSON.stringify({schedules:[item,{ ...item, prompt:'다른 질문' }]})
  writeFileSync(file,body)
  scheduler.load()
  at(T0 + 61 * MIN)
  await scheduler.tick()
  expect(scheduler.all()).toEqual([])
  expect(fire).not.toHaveBeenCalled()
  expect(() => scheduler.add(daily)).toThrow()
  expect(readFileSync(file,'utf8')).toBe(body)
  writeFileSync(file,JSON.stringify({ schedules:[{...item,enabled:false}] }))
  expect(scheduler.add(daily).map(s => s.enabled)).toEqual([false,true])
})

test('등록하지 않은 새 형식의 요청은 저장할 때 보존하되 실행은 하지 않는다', async () => {
  const { scheduler, file, fire, at } = setup()
  const other = { ...daily,id:'other', enabled:true,nextRun:T0,repeat:{kind:'new-type'},prompt:'원문 보존' }
  writeFileSync(file,JSON.stringify({ schedules:[other] }))
  scheduler.load()
  scheduler.add(daily)
  expect(scheduler.all()).toHaveLength(1)
  at(T0 + 60 * MIN)
  await scheduler.tick()
  expect(fire).toHaveBeenCalledOnce()
  expect(JSON.parse(readFileSync(file,'utf8')).schedules).toContainEqual(other)
  expect(statSync(file).mode & 0o777).toBe(0o600)
})

test('다른 창에서 끈 예약은 시작하지 않고, 바뀐 목록과 동시에 등록한 글을 보존한다', async () => {
  const { scheduler, file, at, fire } = setup()
  const [s] = scheduler.add(daily)
  const other = setup({file}).scheduler
  other.load()
  other.setEnabled(s.id,false)
  at(T0 + 60 * MIN)
  await scheduler.tick()
  expect(fire).not.toHaveBeenCalled()
  other.add({...daily,prompt:'다른 창'})
  expect(scheduler.add({...daily,prompt:'현재 창'}).map(row => row.prompt)).toEqual([daily.prompt,'다른 창','현재 창'])
})

test('예약을 저장하지 못하면 메모리에서만 새 요청을 실행하거나 기존 항목을 지우지 않는다', async () => {
  const { scheduler, file, at, fire } = setup()
  const [s] = scheduler.add(daily)
  mkdirSync(file + '.tmp')
  expect(() => scheduler.add({...daily,prompt:'실패한 등록'})).toThrow()
  expect(() => scheduler.remove(s.id)).toThrow()
  expect(scheduler.all()).toEqual([s])
  rmSync(file + '.tmp',{recursive:true})
  at(T0 + 60 * MIN)
  await scheduler.tick()
  expect(fire.mock.calls.map(([row]) => row.prompt)).toEqual([daily.prompt])
})

test('이미 제거한 CLI의 예약 정리는 보관 파일 오류를 보고하되 하네스 제거를 실패로 되돌리지 않는다', async () => {
  const { scheduler, file, fire, at, reportFailure } = setup()
  scheduler.add(daily)
  mkdirSync(file + '.tmp')
  expect(() => scheduler.pauseAgent(daily.agent)).not.toThrow()
  expect(reportFailure).toHaveBeenCalledOnce()
  expect(scheduler.all()[0].enabled).toBe(false)
  writeFileSync(file,'{')
  expect(() => scheduler.pauseAgent(daily.agent)).not.toThrow()
  at(T0 + 61 * MIN)
  await scheduler.tick()
  expect(fire).not.toHaveBeenCalled()
  expect(readFileSync(file,'utf8')).toBe('{')
})

test('실행 결과 저장이 막혀도 다음 점검에서 같은 요청을 다시 보내지 않는다', async () => {
  const { scheduler, file, fire, active, at, reportFailure } = setup()
  scheduler.add(daily)
  mkdirSync(file + '.tmp')
  at(T0 + 60 * MIN)
  await scheduler.tick()
  expect(reportFailure).toHaveBeenCalledOnce()
  expect(scheduler.all()[0].lastResult).toBe(STARTED)
  active.clear()
  rmSync(file + '.tmp', { recursive:true })
  await scheduler.tick()
  expect(fire).toHaveBeenCalledOnce()
  expect(JSON.parse(readFileSync(file,'utf8')).schedules[0].lastResult).toBe(STARTED)
})

test('예약을 여는 도중 다른 창에서 편집하면 새 글이나 실행 상태를 덮어쓰지 않는다', async () => {
  const { scheduler, file, first, finish } = pendingFire()
  const pending = scheduler.tick()
  const other = setup({file}).scheduler
  other.load()
  other.setEnabled(first.id,false)
  other.add({...daily, prompt:'수정 중 추가한 글'})
  finish()
  await pending
  expect(scheduler.all()).toEqual(other.all())
  expect(JSON.parse(readFileSync(file,'utf8')).schedules).toEqual(other.all())
})

test('두 번째 세션을 여는 동안 다른 창이 목록에 추가해도 첫 번째 요청의 전달 완료를 잃지 않는다', async () => {
  const { scheduler, fire, file, at } = setup()
  scheduler.add({...daily,prompt:'먼저'})
  scheduler.add({...daily,prompt:'다음'})
  const other = setup({ file })
  other.scheduler.load()
  let finish!: () => void
  fire.mockResolvedValueOnce('완료').mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve('준비 완료') }))
  at(T0 + 60 * MIN)
  other.at(T0 + 60 * MIN)
  const tick = scheduler.tick()
  await vi.waitFor(() => expect(fire).toHaveBeenCalledTimes(2))
  other.scheduler.add({...daily,prompt:'그 다음'})
  finish()
  await tick
  await scheduler.tick()
  expect(fire.mock.calls.map(([task]) => task.prompt)).toEqual(['먼저','다음'])
  expect(scheduler.all().map(s => s.lastResult)).toEqual([STARTED,STARTED,null])
})
