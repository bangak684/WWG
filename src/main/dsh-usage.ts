import { lstat, open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { zstdDecompress } from 'node:zlib'
import type { AgentSession } from './agents'
import type { Step, UsageStore } from './usage'
import { addUsage, NO_USAGE, type Usage, type UsageReport } from '../shared/usage'
import { dshTokens } from './dsh-stream'
import { indexDshDocument, indexDshPicture, readDshObject, type DshPictures } from './dsh-pictures'

const valid = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
const frame = (data: Buffer) => new Promise<{ buffer: Buffer; engine: { bytesWritten: number } }>((resolve, reject) => {
  zstdDecompress(data, { info: true, maxOutputLength: 32 * 1024 * 1024 }, (err, result) =>
    err ? reject(err) : resolve(result as unknown as { buffer: Buffer; engine: { bytesWritten: number } }))
})
const names = new Map([['opencode-go','deepseek/go'], ['deepseek-official','deepseek/official'], ['wwg-coralbricks','deepseek/coral']])
type Cache = { file: string; dir: string; inode: number; offset: number; modified: number; seq: number; turn: number; last: Usage; time?: number; pictures: DshPictures }
const eligible = (s: AgentSession) => s.agent === 'deepseek' && /^[0-9a-f-]{36}$/i.test(s.sessionId)
export function dshUsage(root: string, store: UsageStore, registered: () => AgentSession[]) {
  const cache = new Map<string, Cache>()
  let incomplete = 0
  async function read(file: string, s: AgentSession) {
    const id = s.sessionId
    const stat = await lstat(file)
    if (!stat.isFile()) throw Error()
    const previous = cache.get(id)
    const resume = previous && previous.file === file && previous.dir === s.dir && previous.inode === stat.ino
    if (resume && previous.offset === stat.size && previous.modified === stat.mtimeMs) return
    const state: Cache = resume && previous.offset < stat.size ? { ...previous } :
      { file, dir: s.dir, inode: stat.ino, offset: 0, modified: 0, seq: -1, turn: -1, last: NO_USAGE, pictures: new Map() }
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
            if (e?.type === 'tool/result') indexDshPicture(state.pictures, s.dir, e.data)
            if (e?.type === 'tool/call') indexDshDocument(state.pictures, s.dir, e.data)
            if ((e?.type !== 'assistant/message' && e?.type !== 'assistant/attempt') || !valid(e.seq) || e.seq <= state.seq) continue
            const stream = e.data?.stream
            const u = dshTokens(e.data?.usage ?? (Array.isArray(stream)
              ? stream.findLast(item => item?.type === 'chunk' && item.chunk?.type === 'usage')?.chunk.usage : undefined))
            if (!u || !valid(e.time) || e.time > 8.64e15) continue
            const usage = { inputTokens: u.inputTokens, outputTokens: u.outputTokens, costUsd: null }
            const provider = names.get(e.data.message?.source?.provider) ?? 'deepseek'
            steps.push({ seq: e.seq, time: e.time, provider, usage })
            state.seq = e.seq
            state.time = e.time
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
  // 개별 요청 완료 시 등록된 모든 대화의 압축 기록을 다시 읽지 않는다.
  const reading = new Map<string, Promise<void>>()
  function load(file: string, s: AgentSession) {
    const prior = reading.get(s.sessionId)
    if (prior) return prior
    const job = read(file, s).finally(() => reading.delete(s.sessionId))
    reading.set(s.sessionId, job)
    return job
  }
  async function readOne(s: AgentSession) {
    const known = cache.get(s.sessionId)
    if (known?.dir === s.dir) return load(known.file, s)
    for (const group of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (!group.isDirectory()) continue
      const folder = join(root, group.name, s.sessionId)
      if (!(await lstat(folder).catch(() => null))?.isDirectory()) continue
      return load(join(folder, 'session.v4.jsonl.zstd'), s)
    }
  }
  async function scan() {
    const sessions = registered().filter(eligible)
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
            await load(join(dir, child.name, 'session.v4.jsonl.zstd'), s)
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
    async picture(id: string, dir: string, call: string, file: string, preview: boolean) {
      const s = registered().find(s => s.sessionId === id && s.dir === dir && eligible(s))
      if (!s) return
      await readOne(s)
      const state = cache.get(id)
      if (state?.dir === dir) return readDshObject(join(root, '..'), state.pictures, dir, call, file, preview)
    },
    async session(id: string, expectedSeq?: number) {
      const s = registered().find(s => s.sessionId === id && eligible(s))
      if (!s) return { total: null }
      // 최종 스트림 알림 직후에는 하네스가 마지막 압축 프레임을 아직 쓰고 있을 수 있다.
      for (const delay of [0, 80, 180]) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay))
        await readOne(s).catch(() => {})
        if (expectedSeq === undefined || (cache.get(id)?.seq ?? -1) >= expectedSeq) break
      }
      const saved = cache.get(id)
      return { total: store.of(id), last: saved?.last, time: saved?.time }
    },
    async report(now: number): Promise<UsageReport> {
      await refresh()
      return { ...store.report(now, true), incomplete, sessions: registered().map(({sessionId:id, title, agent}) => ({
        id, title, agent, total: store.of(id),
      })) }
    },
  }
}
