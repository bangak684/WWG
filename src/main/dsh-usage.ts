import { lstat, open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { zstdDecompress } from 'node:zlib'
import type { AgentSession } from './agents'
import type { Step, UsageStore } from './usage'
import { addUsage, NO_USAGE, type Usage, type UsageReport } from '../shared/usage'

const valid = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
const frame = (data: Buffer) => new Promise<{ buffer: Buffer; engine: { bytesWritten: number } }>((resolve, reject) => {
  zstdDecompress(data, { info: true, maxOutputLength: 32 * 1024 * 1024 }, (err, result) =>
    err ? reject(err) : resolve(result as unknown as { buffer: Buffer; engine: { bytesWritten: number } }))
})
const names = new Map([['opencode-go','deepseek/go'], ['deepseek-official','deepseek/official'], ['wwg-coralbricks','deepseek/coral']])
type Cache = { file: string; inode: number; offset: number; modified: number; seq: number; turn: number; last: Usage }
export function dshUsage(root: string, store: UsageStore, registered: () => AgentSession[]) {
  const cache = new Map<string, Cache>()
  let incomplete = 0
  async function read(file: string, s: AgentSession) {
    const id = s.sessionId
    const stat = await lstat(file)
    if (!stat.isFile()) throw Error()
    const previous = cache.get(id)
    const resume = previous && previous.file === file && previous.inode === stat.ino
    if (resume && previous.offset === stat.size && previous.modified === stat.mtimeMs) return
    const state = resume && previous.offset < stat.size ? { ...previous } :
      { file, inode: stat.ino, offset: 0, modified: 0, seq: -1, turn: -1, last: NO_USAGE }
    const steps: Step[] = []
    const fd = await open(file, 'r')
    try {
      // Read a bounded compressed window. An unfinished last frame is retried on the next scan.
      while (state.offset < stat.size) {
        const chunk = Buffer.allocUnsafe(Math.min(stat.size - state.offset, 8 * 1024 * 1024))
        const { bytesRead } = await fd.read(chunk, 0, chunk.length, state.offset)
        if (!bytesRead) break
        let pos = 0
        while (pos < bytesRead) {
          let result
          try { result = await frame(chunk.subarray(pos, bytesRead)) }
          catch (err) { if (pos && state.offset < stat.size && bytesRead === 8 * 1024 * 1024) break; throw err }
          const size = result.engine.bytesWritten
          if (!size || size > bytesRead - pos || !result.buffer.length) {
            if (pos && bytesRead === 8 * 1024 * 1024) break
            throw Error()
          }
          for (const line of result.buffer.toString().split('\n')) {
            if (!line.trim()) continue
            const e = JSON.parse(line)
            if (!state.offset && state.seq < 0) {
              if (e?.type !== 'session' || e.id !== id || e.cwd !== s.dir) throw Error()
              state.seq = 0
              continue
            }
            if (e?.type !== 'assistant/message' || !valid(e.seq) || e.seq <= state.seq) continue
            const u = e.data?.usage
            if (!u || !valid(e.time) || e.time > 8.64e15 || !valid(u.inputTokens) || !valid(u.outputTokens)) continue
            const extra = [u.cacheReadTokens, u.cacheWriteTokens].filter(valid).reduce((sum: number, n: number) => sum + n, 0)
            const inputTokens = valid(u.totalTokens) && u.totalTokens >= u.inputTokens + u.outputTokens ? u.totalTokens - u.outputTokens : u.inputTokens + extra
            if (!valid(inputTokens)) continue
            const usage = { inputTokens, outputTokens: u.outputTokens, costUsd: null }
            const provider = names.get(e.data.message?.source?.provider) ?? 'deepseek'
            steps.push({ seq: e.seq, time: e.time, provider, usage })
            state.seq = e.seq
            state.last = addUsage(e.data.turn === state.turn ? state.last : NO_USAGE, usage)
            state.turn = e.data.turn
          }
          pos += size
          state.offset += size
        }
      }
    } finally {
      await fd.close()
      if (steps.length) store.importSteps(id, s.dir, steps)
      if (state.offset > 0) {
        state.modified = stat.mtimeMs
        cache.set(id, state)
      }
    }
  }
  async function scan() {
    const sessions = registered().filter(s => s.agent === 'deepseek' && /^[0-9a-f-]{36}$/i.test(s.sessionId))
    const wanted = new Map(sessions.map(s => [s.sessionId, s]))
    for (const id of cache.keys()) if (!wanted.has(id)) cache.delete(id)
    if (sessions.length) {
      for (const group of await readdir(root, { withFileTypes: true }).catch(() => [])) {
        if (!group.isDirectory()) continue
        const dir = join(root, group.name)
        for (const child of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
          const s = wanted.get(child.name)
          if (!s || !child.isDirectory()) continue
          try {
            await read(join(dir, child.name, 'session.v4.jsonl.zstd'), s)
            wanted.delete(child.name)
          } catch { /* keep the last complete records and show a warning */ }
        }
      }
    }
    incomplete = wanted.size
  }
  let pending: Promise<void> | undefined
  const refresh = () => pending ??= scan().finally(() => { pending = undefined })
  return {
    async session(id: string) {
      if (pending) await pending
      await refresh()
      return { total: store.of(id), last: cache.get(id)?.last }
    },
    async report(now: number): Promise<UsageReport> {
      await refresh()
      return { ...store.report(now, true), incomplete, sessions: registered().map(({sessionId:id, title, agent}) => ({
        id, title, agent, total: store.of(id),
      })) }
    },
  }
}
