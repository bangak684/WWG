import { expect, test, vi } from 'vitest'
import { processReader, processTree } from './process-sample'

const rows = [
  ' 12 11 3.3 1024', '10 1 11.1 4096', '11 10 106.4 8192', '14 10 0.2 2048',
  '15 10 1.5 512', '16 15 9 512', '20 1 70.8 51200', '21 20 200 60000',
  '22 10 NaN 1024', '23 10 0 -34', '24 10 1 99 text', '11 10 0 1000000',
].join('\n')

test('현재 앱 및 해당 CLI의 자손만 포함하고 표본 수집기와 다른 앱, 잘못된 행은 제외한다', () => {
  const report = processTree(rows, 10, 11, 15)
  expect(report).toEqual({
    app: { processes: 4, cpu: 121, rssMiB: 15 },
    cli: { processes: 2, cpu: 109.7, rssMiB: 9 },
  })
  expect(processTree(rows, 10, 20)?.cli).toBeUndefined()
  expect(processTree(rows, 10, 12)?.cli).toBeUndefined()
  expect(processTree(rows, 13, 11)).toBeNull()
})

test('루프가 있는 표에서도 무한히 순회하지 않는다', () => {
  expect(processTree('8 9 1.1 10\n9 8 0.7 2048', 8, undefined)?.app.processes).toBe(2)
})

test('동시 요청과 빠른 재조회는 한 번만 읽되 다른 세션의 결과를 섞지 않는다', async () => {
  let now = 0
  const run = vi.fn(async () => ({ rows }))
  const read = processReader(run, 10, () => now)
  const [a, b] = await Promise.all([read(11), read(14)])
  expect(a?.cli?.processes).toBe(2)
  expect(b?.cli?.processes).toBe(1)
  now = 1400
  expect((await read(11))?.at).toBe(0)
  expect(run).toHaveBeenCalledOnce()
  now = 1500
  run.mockRejectedValueOnce(new Error('no access'))
  expect(await read(11)).toBeNull()
  now = 3200
  expect((await read())?.at).toBe(now)
  expect(run).toHaveBeenCalledTimes(3)
})
