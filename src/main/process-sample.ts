import { execFile } from 'node:child_process'
import type { ProcessLoad, ProcessSample } from '../shared/session-health'

// ps의 숫자 네 열만 사용한다. PID나 다른 앱의 정보는 창으로 전달하지 않는다.
export function processTree(rows: string, root: number, cli: number | undefined, sampler?: number): Omit<ProcessSample, 'at'> | null {
  type Row = { pid: number; cpu: number; rss: number }
  const all = new Map<number, Row>()
  const children = new Map<number, Row[]>()
  for (const line of rows.split('\n')) {
    const fields = line.trim().split(/\s+/)
    if (fields.length !== 4 || !fields.every(x => /^\d+(?:\.\d+)?$/.test(x))) continue
    const [pid, ppid, cpu, rss] = fields.map(Number)
    if (!(pid > 0) || pid === sampler || all.has(pid) || !Number.isSafeInteger(pid) || !Number.isSafeInteger(ppid) ||
        !Number.isFinite(cpu) || !Number.isSafeInteger(rss)) continue
    const row = { pid, cpu, rss }
    all.set(pid, row)
    const group = children.get(ppid) ?? []
    group.push(row)
    children.set(ppid, group)
  }
  const main = all.get(root)
  if (!main) return null
  const sum = (first: Row): ProcessLoad => {
    let memory = 0, percent = 0
    const queue = [first]
    const seen = new Set<number>()
    for (const row of queue) {
      if (seen.has(row.pid)) continue
      seen.add(row.pid)
      memory += row.rss
      percent += row.cpu
      for (const child of children.get(row.pid) ?? []) queue.push(child)
    }
    return { processes: seen.size, cpu: Math.round(percent * 10) / 10, rssMiB: Math.round(memory / 1024 * 10) / 10 }
  }
  const agent = children.get(root)?.find(x => x.pid === cli)
  return { app: sum(main), ...(agent && { cli: sum(agent) }) }
}

// 진단 화면을 열었을 때만 실행한다. 빠른 중복 요청은 같은 표본을 사용한다.
export function processReader(read: () => Promise<{ rows: string; sampler?: number }>, root: number, now = Date.now) {
  let last: { start: number; sample: ReturnType<typeof read> } | undefined
  return async (cli?: number): Promise<ProcessSample | null> => {
    const start = now()
    if (!last || start < last.start || start - last.start >= 1500) {
      const frame = { start, sample: read() }
      last = frame
      // 창을 닫아 더는 조회가 없어도 이 표본이 메모리에 남지 않게 한다.
      setTimeout(() => { if (last === frame) last = undefined }, 1500).unref()
    }
    const current = last
    try {
      const { rows, sampler } = await current.sample
      const result = processTree(rows, root, cli, sampler)
      return result && { at: current.start, ...result }
    } catch { return null }
  }
}

export const readProcessSample = processReader(() => new Promise((resolve, reject) => {
  const ps = execFile('/bin/ps', ['-x', '-o', 'pid=,ppid=,pcpu=,rss='], {
    env: { LC_ALL: 'C' }, timeout: 1500, maxBuffer: 2_000_000,
  }, (err, rows) => {
    if (err) reject(err)
    else resolve({ rows, sampler: ps.pid })
  })
}), process.pid)
