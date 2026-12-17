import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import type { Schedule, ScheduleInput } from '../shared/types'
import { isScheduleInput, MISSED_ONCE, MISSED_REPEAT, PAST_TIME, Scheduler, SKIPPED_BUSY, SKIPPED_WORKSPACE, STARTED } from './schedules'

const T0 = new Date(2026, 11, 13, 8, 0).getTime()
const MIN = 60_000
const daily: ScheduleInput = { workspace: '/a', agent: 'claude', prompt: '어제 커밋을 정리해줘', repeat: { kind: 'daily', time: '09:00' }, worktree: false }

function setup(over: { file?: string; workspaces?: string[]; fail?: boolean } = {}) {
  let now = T0
  const file = over.file ?? join(mkdtempSync(join(tmpdir(), 'wwg-sch-')), 'schedules.json')
  const active = new Set<string>()
  let n = 0
  const fire = vi.fn(async (_s: Schedule) => {
    if (over.fail) throw new Error('폴더가 없습니다')
    const key = `new:${++n}`
    active.add(key)
    return key
  })
  const emit = vi.fn()
  const scheduler = new Scheduler({ file, agents: ['claude', 'omp'], now: () => now, workspaces: () => over.workspaces ?? ['/a'], fire, isActive: (k) => active.has(k), emit })
  return { scheduler, fire, emit, file, active, at: (t: number) => { now = t } }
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
  const file = join(mkdtempSync(join(tmpdir(), 'wwg-sch-')), 'schedules.json')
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
