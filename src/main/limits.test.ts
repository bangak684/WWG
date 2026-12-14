import { expect, test, vi } from 'vitest'
import { createLimits } from './limits'

const parsed = (left: number) => ({ plan: 'max', note: null, windows: [{ label: '주간', leftPercent: left, resetsAt: null }] })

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
