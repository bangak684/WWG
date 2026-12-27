import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir, realpath, type FileHandle } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { zstdDecompress } from 'node:zlib'
import type { AgentSession } from './agents'
import type { Step, UsageStore } from './usage'
import type { UsageReport } from '../shared/usage'
import { dshTokens, mergeDshTokens, type CountedTokens } from './dsh-stream'
import { indexDshDocument, indexDshPicture, readDshObject, type DshPictures } from './dsh-pictures'

const valid = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
const READ_SIZE = 8 * 1024 * 1024
const FRAME_LIMIT = 32 * 1024 * 1024
const frame = (data: Buffer) => new Promise<Buffer>((resolve, reject) => {
  zstdDecompress(data, { maxOutputLength:FRAME_LIMIT }, (err, result) => err ? reject(err) : resolve(result))
})

// Node는 끝 블록이나 체크섬이 아직 없어도 일부 본문을 돌려준다.
// RFC 8878 §3.1.1에 따라 완전한 프레임만 디코더에 넘긴다. 0은 미완성, -1은 손상.
function frameSize(data: Buffer) {
  if (data.length < 5) return 0
  const flags = data[4]
  if (data.readUInt32LE(0) !== 0xfd2fb528 || (flags & 8)) return -1
  const single = !!(flags & 32)
  const dictionary = [0,1,2,4][flags & 3]
  const content = [single ? 1 : 0,2,4,8][flags >>> 6]
  let offset = 5 + (single ? 0 : 1) + dictionary + content
  while (offset + 3 <= data.length) {
    const header = data.readUIntLE(offset, 3)
    const type = (header >>> 1) & 3
    const size = header >>> 3
    if (type === 3 || size > 128 * 1024) return -1
    offset += 3 + (type === 1 ? 1 : size)
    if (header & 1) {
      if (flags & 4) offset += 4
      return offset <= data.length ? offset : 0
    }
  }
  return 0
}

const names = new Map([['opencode-go','deepseek/go'], ['deepseek-official','deepseek/official'], ['wwg-coralbricks','deepseek/coral']])
type Cache = {
  file: string; dir: string; device: number; inode: number; offset: number; modified: number; changed: number
  boundary: string; complete: boolean; seq: number; turn: number; last?: CountedTokens; time?: number; pictures: DshPictures
}

// 덮어쓰기는 inode를 유지할 수 있다. 이어 읽기 전 헤더와 마지막으로 검증한 경계의
// 압축 바이트를 비교한다. 큰 기록에서도 이전 본문을 메모리에 담아 두지 않는다.
async function boundary(fd: FileHandle, end: number) {
  const size = Math.min(1024, end)
  const bytes = Buffer.allocUnsafe(size)
  const head = end <= size ? size : size / 2
  if ((await fd.read(bytes, 0, head, 0)).bytesRead !== head) throw Error()
  if (head < size && (await fd.read(bytes, head, head, end - head)).bytesRead !== head) throw Error()
  return createHash('sha256').update(bytes).digest('hex')
}
const eligible = (s: AgentSession) => s.agent === 'deepseek' && /^[0-9a-f-]{36}$/i.test(s.sessionId)
function reportedTokens(data?: { usage?:unknown; stream?:unknown }) {
  const final = dshTokens(data?.usage)
  if (final || !Array.isArray(data?.stream)) return final
  for (let i = data.stream.length - 1; i >= 0; --i) {
    const item = data.stream[i]
    if (item?.type !== 'chunk' || item.chunk?.type !== 'usage') continue
    const usage = dshTokens(item.chunk.usage)
    if (usage) return usage
  }
}

export function dshUsage(root: string, store: UsageStore, registered: () => AgentSession[]) {
  const cache = new Map<string, Cache>()
  let incomplete = 0
  async function read(file: string, s: AgentSession, restart = false): Promise<Cache> {
    const id = s.sessionId
    const stat = await lstat(file)
    if (!stat.isFile() || !stat.size || await realpath(file) !== join(await realpath(root), relative(root, file))) throw Error()
    // 사용량 파일만 이전 시점으로 돌아갈 수도 있다. 원본의 압축 위치와 저장한 단계가 함께 유효해야 한다.
    const previous = restart ? undefined : cache.get(id)
    const same = previous && previous.file === file && previous.dir === s.dir && previous.device === stat.dev &&
      previous.inode === stat.ino && store.canResumeSteps(id, previous.seq)
    if (same && previous.complete && previous.offset === stat.size && previous.modified === stat.mtimeMs && previous.changed === stat.ctimeMs) return previous
    const steps: Step[] = []
    const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await fd.stat()
      if (!info.isFile() || info.ino !== stat.ino || info.dev !== stat.dev) throw Error()
      const resume = same && previous.offset < stat.size && previous.boundary === await boundary(fd, previous.offset)
      const state: Cache = resume ? { ...previous, pictures:new Map(previous.pictures) } :
        { file, dir:s.dir, device:stat.dev, inode:stat.ino, offset:0, modified:0, changed:0, boundary:'', complete:false,
          seq:-1, turn:-1, pictures:new Map() }
      // 끝까지 읽은 프레임만 반영한다. 쓰이는 중인 마지막 프레임은 다음 요청에서 다시 읽는다.
      let capacity = READ_SIZE
      frames: while (state.offset < stat.size) {
        const chunk = Buffer.allocUnsafe(Math.min(stat.size - state.offset, capacity))
        const { bytesRead } = await fd.read(chunk, 0, chunk.length, state.offset)
        if (!bytesRead) break
        let pos = 0
        while (pos < bytesRead) {
          const size = frameSize(chunk.subarray(pos, bytesRead))
          if (size < 0) break frames
          if (!size) {
            if (state.offset + bytesRead - pos >= stat.size) break frames
            if (pos) break // 다음 읽기는 이 프레임의 머리에서 시작한다.
            if (capacity >= FRAME_LIMIT) break frames
            capacity *= 2
            continue frames
          }
          capacity = READ_SIZE
          const result = await frame(chunk.subarray(pos, pos + size)).catch(() => null)
          if (!result) break frames
          let events
          try { events = result.toString().split('\n').filter(line => line.trim()).map(line => JSON.parse(line)) }
          catch { break frames }
          // 프레임 안에 다른 세션의 헤더가 있으면 사용량과 첨부를 하나도 적용하지 않는다.
          if (events.some(e => e?.type === 'session' && (e.id !== id || e.cwd !== s.dir))) break frames
          for (const e of events) {
            if (state.seq < 0) {
              if (e?.type !== 'session' || e.id !== id || e.cwd !== s.dir) throw Error()
              state.seq = 0
              continue
            }
            if (e?.type === 'tool/result') indexDshPicture(state.pictures, s.dir, e.data)
            if (e?.type === 'tool/call') indexDshDocument(state.pictures, s.dir, e.data)
            if ((e?.type !== 'assistant/message' && e?.type !== 'assistant/attempt') || !valid(e.seq) || e.seq <= state.seq) continue
            const u = reportedTokens(e.data)
            if (!u || !valid(e.time) || e.time > 8.64e15) continue
            const turn = valid(e.data.turn) ? e.data.turn : -1
            const last = mergeDshTokens(turn >= 0 && turn === state.turn ? state.last : undefined, u)
            if (!last) continue
            const usage = { inputTokens: u.inputTokens, outputTokens: u.outputTokens, costUsd: null }
            const provider = names.get(e.data.message?.source?.provider) ?? 'deepseek'
            steps.push({ seq: e.seq, time: e.time, provider, usage })
            state.seq = e.seq
            state.time = e.time
            state.last = last
            state.turn = turn
          }
          pos += size
          state.offset += size
        }
      }
      if (state.seq < 0 || !state.offset) throw Error()
      state.boundary = await boundary(fd, state.offset)
      const latest = await fd.stat()
      if (latest.size < stat.size || (latest.size === stat.size && latest.ctimeMs !== stat.ctimeMs)) throw Error()
      if (resume && !store.canResumeSteps(id, previous.seq)) return read(file, s, true)
      try {
        if (steps.length) store.importSteps(id, s.dir, steps)
      } catch {
        // 검증한 첨부는 열 수 있다. 저장하지 못한 단계는 캐시하거나 최근 차례로 보고하지 않는다.
        return { ...state, complete:false, last:undefined }
      }
      state.modified = stat.mtimeMs
      state.changed = stat.ctimeMs
      state.complete = state.offset === stat.size
      cache.set(id, state)
      return state
    } finally {
      await fd.close()
    }
  }
  // 개별 요청 완료 시 등록된 모든 대화의 압축 기록을 다시 읽지 않는다.
  const reading = new Map<string, Promise<Cache>>()
  function load(file: string, s: AgentSession) {
    const key = JSON.stringify([file, s.dir])
    const prior = reading.get(key)
    if (prior) return prior
    const job = read(file, s).finally(() => reading.delete(key))
    reading.set(key, job)
    return job
  }
  async function readOne(s: AgentSession) {
    const known = cache.get(s.sessionId)
    const attempt = (file: string) => load(file, s).catch(() => undefined)
    if (known?.dir === s.dir) {
      const latest = await attempt(known.file)
      if (latest) return latest
    }
    for (const group of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (!group.isDirectory()) continue
      const folder = join(root, group.name, s.sessionId)
      if (!(await lstat(folder).catch(() => null))?.isDirectory()) continue
      const file = join(folder, 'session.v4.jsonl.zstd')
      if (known?.dir === s.dir && known.file === file) continue
      const state = await attempt(file)
      if (state) return state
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
            const state = await load(join(dir, child.name, 'session.v4.jsonl.zstd'), s)
            if (state.complete) wanted.delete(child.name)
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
      const state = await readOne(s)
      if (state?.dir === dir) return readDshObject(join(root, '..'), state.pictures, dir, call, file, preview)
    },
    async session(id: string, expectedSeq?: number) {
      const s = registered().find(s => s.sessionId === id && eligible(s))
      if (!s) return { total: null }
      // 최종 스트림 알림 직후에는 하네스가 마지막 압축 프레임을 아직 쓰고 있을 수 있다.
      let saved: Cache | undefined
      for (const delay of [0, 80, 180]) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay))
        saved = await readOne(s)
        if (expectedSeq === undefined || (saved?.seq ?? -1) >= expectedSeq) break
      }
      // 기존 ACP 합계가 있더라도 하네스에서 새로 계측하지 않았다면 ACP가 계속 집계하게 한다.
      const total = store.of(id, true)
      if (!total || !saved?.last || (expectedSeq !== undefined && saved.seq !== expectedSeq)) return { total }
      const { inputTokens, outputTokens } = saved.last
      return { total, last:{ inputTokens, outputTokens, costUsd:null }, time:saved.time, turnUsage:saved.last }
    },
    async report(now: number): Promise<UsageReport> {
      await refresh()
      return { ...store.report(now, true), incomplete, sessions: registered().map(({sessionId:id, title, agent}) => ({
        id, title, agent, total: store.of(id),
      })) }
    },
  }
}
