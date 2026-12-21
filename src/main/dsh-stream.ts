import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { MeterListener, TurnLive, TurnTokens } from '../shared/turn-tokens'
import type { AgentDef } from './agents'

export function isDshAcp(def: AgentDef) {
  return def.id === 'deepseek' && basename(def.command) === 'dsh' && def.args[0] === 'acp'
}

// 하네스 프로필은 변경하지 않는다. CoralBricks 등 기존 --patch 뒤에 추가한다.
export function dshOverlay(def: AgentDef) {
  if (!isDshAcp(def)) return
  const dir = import.meta.url.includes('/app.asar/')
    ? join(process.resourcesPath, 'dsh-meter')
    : fileURLToPath(new URL('../../resources/dsh-meter/', import.meta.url))
  const patch = join(dir, 'patch.json')
  if (existsSync(patch) && existsSync(join(dir, 'meter.mjs'))) return patch
}

const count = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0
type CountedTokens = TurnTokens & { inputTokens: number; outputTokens: number; totalTokens: number }
export function dshTokens(value: unknown): CountedTokens | undefined {
  if (!value || typeof value !== 'object') return
  const u = value as Record<string, unknown>
  if (!count(u.inputTokens) || !count(u.outputTokens)) return
  const cached = [u.cacheReadTokens, u.cacheWriteTokens].filter(count).reduce((n, v) => n + v, 0)
  const input = count(u.totalTokens) && u.totalTokens >= u.inputTokens + u.outputTokens
    ? u.totalTokens - u.outputTokens : u.inputTokens + cached
  if (!count(input + u.outputTokens)) return
  return {
    inputTokens: input, outputTokens: u.outputTokens, totalTokens: input + u.outputTokens,
    ...(cached && cached <= input && { cachedTokens: cached }),
    ...(count(u.reasoningTokens) && u.reasoningTokens > 0 && u.reasoningTokens <= u.outputTokens && { thoughtTokens: u.reasoningTokens }),
  }
}

const perSecond = (n: number, ms: number) => Math.round(n * 10000 / ms) / 10

// session/prompt마다 새로 만든다. 완료된 단계는 보고값으로 교체하고 현재 생성분만 추정한다.
export function dshStream(id: string, emit: MeterListener) {
  let revision = -1, seq = -1
  let active = false, finished = false
  let output = 0, timedTokens = 0, duration = 0
  let estimated = false
  let usage: CountedTokens | undefined
  let samples: { at: number; output: number }[] = []
  let stale: ReturnType<typeof setTimeout> | undefined
  let last: TurnLive | undefined
  const publish = (live: TurnLive, report = false) => {
    clearTimeout(stale)
    last = live
    emit(id, { turnLive: live, ...(report && usage && { turnUsage: usage, turnUsageInterim: live.phase !== 'done' || live.estimated }), ...(seq >= 0 && { seq }) })
    if (live.rate !== undefined) stale = setTimeout(() => publish({ ...live, rate: undefined }), 1500)
  }
  return {
    update(p: Record<string, unknown>) {
      if (finished || p.sessionId !== id || !count(p.revision) || p.revision <= revision) return
      if (p.kind === 'start') {
        revision = p.revision
        samples = []
        active = true
        publish({ phase: 'waiting', outputTokens: output, estimated: estimated || !usage })
      } else if (p.kind === 'sample' && active && count(p.at) && count(p.output)) {
        const { phase, at } = p
        if (phase !== 'reasoning' && phase !== 'answer' && phase !== 'tool') return
        revision = p.revision
        if (samples.length && at - samples.at(-1)!.at > 1500) samples = []
        samples = samples.filter(s => at >= s.at && at - s.at <= 3000)
        const start = samples[0]
        samples.push({ at, output: p.output })
        const rate = start && at - start.at >= 200 && p.output > start.output
          ? perSecond(p.output - start.output, at - start.at) : undefined
        publish({ phase, outputTokens: output + p.output, estimated: true, rate })
      } else if (p.kind === 'end' && active) {
        revision = p.revision
        active = false
        if (count(p.seq) && p.seq > seq) {
          seq = p.seq
          const u = dshTokens(p.usage)
          const tokens = u?.outputTokens ?? (count(p.output) ? p.output : 0)
          output += tokens
          if (u && u.totalTokens > 0) {
            const cachedTokens = (usage?.cachedTokens ?? 0) + (u.cachedTokens ?? 0)
            const thoughtTokens = (usage?.thoughtTokens ?? 0) + (u.thoughtTokens ?? 0)
            usage = {
              inputTokens: (usage?.inputTokens ?? 0) + u.inputTokens,
              outputTokens: (usage?.outputTokens ?? 0) + u.outputTokens,
              totalTokens: (usage?.totalTokens ?? 0) + u.totalTokens,
              ...(cachedTokens && { cachedTokens }), ...(thoughtTokens && { thoughtTokens }),
            }
          } else if (tokens > 0) estimated = true
          if (count(p.at) && count(p.first) && p.at - p.first >= 100 && tokens > 0) {
            timedTokens += tokens
            duration += p.at - p.first
          }
        }
        publish({ phase: 'waiting', outputTokens: output, estimated: estimated || !usage }, true)
      }
    },
    finish() {
      if (finished) return
      finished = true
      clearTimeout(stale)
      if (!last) return
      publish({ phase: 'done', outputTokens: last.outputTokens, estimated: last.estimated,
        ...(duration > 0 && { average: perSecond(timedTokens, duration) }) }, true)
    },
  }
}
