import { expect, test, vi } from 'vitest'
import { cliSources, createLimits } from './limits'

const parsed = (left: number) => ({ plan: 'max', note: null, windows: [{ label: '주간', leftPercent: left, resetsAt: null }] })

test.each(['ok','failed','timeout'])('Claude 한도 전용 실행의 입력 대기와 연결을 함께 끝낸다 · %s', async mode => {
  vi.useFakeTimers()
  try {
    const closed = vi.fn(), input = vi.fn()
    const query: Parameters<typeof cliSources>[0]['query'] = ({ prompt }) => {
      void prompt[Symbol.asyncIterator]().next().then(input)
      return {
        close:closed,
        usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => {
          if (mode === 'failed') throw new Error('quota failure')
          if (mode === 'timeout') return new Promise(() => {})
          return { rate_limits_available:false, rate_limits:null }
        },
      }
    }
    const sources = cliSources({ env:{}, cwd:'/', query }).filter(s => s.id === 'claude')
    const pending = createLimits({ sources }).read(false)
    await vi.advanceTimersByTimeAsync(20_010)
    await pending
    expect(closed).toHaveBeenCalledOnce()
    expect(input).toHaveBeenCalledWith(expect.objectContaining({ done:true }))
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

test('CLI마다 한도를 읽고, 실패한 것은 까닭을 적는다', async () => {
  const limits = createLimits({ now: () => 0, sources: [
    { id: 'claude', name: 'Claude Code', read: async () => parsed(56) },
    { id: 'codex', name: 'Codex', read: async () => { throw Object.assign(new Error('spawn codex ENOENT'), { code: 'ENOENT' }) } },
    { id: 'muse', name: 'Muse Code', read: async () => { throw new Error('로그인이 필요합니다') } },
  ] })
  expect(await limits.read(false)).toEqual([
    { id: 'claude', name: 'Claude Code', ...parsed(56) },
    { id: 'codex', name: 'Codex', plan: null, windows: [], note: '설치되어 있지 않습니다.' },
    { id: 'muse', name: 'Muse Code', plan: null, windows: [], note: '읽지 못했습니다: 로그인이 필요합니다' },
  ])
})

test('1분 안에 다시 물으면 읽어 둔 것을 주고, 새로 읽으라고 하면 다시 읽는다', async () => {
  const clock = { t: 0 }
  const read = vi.fn(async () => parsed(50))
  const limits = createLimits({ now: () => clock.t, sources: [{ id: 'claude', name: 'Claude Code', read }] })
  await limits.read(false)
  clock.t = 59_000
  await limits.read(false)
  expect(read).toHaveBeenCalledTimes(1)
  await limits.read(true)
  expect(read).toHaveBeenCalledTimes(2)
  clock.t = 200_000
  await limits.read(false)
  expect(read).toHaveBeenCalledTimes(3)
})

test('동시 요청은 한 번만 묻고 더 늦게 끝난 과거 결과로 최신 한도를 바꾸지 않는다', async () => {
  let finish!: (value: ReturnType<typeof parsed>) => void
  const read = vi.fn(async () => parsed(80))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const limits = createLimits({ sources: [{ id:'codex', name:'Codex', read }] })
  const first = limits.read(false)
  const same = limits.read(false)
  expect(read).toHaveBeenCalledOnce()
  expect((await limits.read(true))[0].windows[0].leftPercent).toBe(80)
  finish(parsed(10))
  expect(await same).toEqual(await first)
  expect((await limits.read(false))[0].windows[0].leftPercent).toBe(80)
  expect(read).toHaveBeenCalledTimes(2)
})

test('시계가 뒤로 가거나 조회 동의가 바뀌면 캐시를 즉시 갱신한다', async () => {
  let now = 50_000
  const read = vi.fn(async () => parsed(now))
  const limits = createLimits({ now:() => now, sources:[{ id:'deepseek', name:'DeepSeek', read }] })
  await limits.read(false)
  now--
  await limits.read(false)
  expect(read).toHaveBeenCalledTimes(2)
  limits.invalidate()
  await limits.read(false)
  expect(read).toHaveBeenCalledTimes(3)
})

test('한도 오류에서 원문, 키, 계정을 숨기고 명시적인 로그인 오류와 네트워크 장애를 분리한다', async () => {
  const limits = createLimits({ sources:['HTTP 503 authentication required', 'HTTP 401', 'API_KEY=secret-test'].map((message, i) => ({
    id:String(i), name:'test', read:async () => { throw new Error(message + ' person@example.test Bearer secret-test') },
  })) })
  const rows = await limits.read(false)
  expect(JSON.stringify(rows)).not.toMatch(/secret-test|person@example|Bearer/)
  expect(rows[0].note).toMatch(/네트워크|서비스/)
  expect(rows[1].note).toMatch(/로그인/)
})

test('관리 중인 실행 파일은 건너뛰고 잠금이 풀리면 다시 읽으며 다른 CLI는 독립적으로 완료한다', async () => {
  let updating = true
  let finish!: (value: ReturnType<typeof parsed>) => void
  const codex = vi.fn(async () => parsed(35))
  const claude = vi.fn(async () => parsed(40)).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const limits = createLimits({
    sources:[{ id:'codex', name:'Codex', read:codex }, { id:'claude', name:'Claude', read:claude }],
    locked:id => id === 'codex' && updating,
  })
  const first = limits.read(false)
  expect(codex).not.toHaveBeenCalled()
  expect(limits.busy('codex')).toBe(false)
  expect(limits.busy('claude')).toBe(true)
  finish(parsed(10))
  expect((await first)[0].note).toContain('관리')
  expect(limits.busy('claude')).toBe(false)
  updating = false
  expect((await limits.read(false))[0].windows[0]?.leftPercent).toBe(35)
  expect(codex).toHaveBeenCalledOnce()
})
