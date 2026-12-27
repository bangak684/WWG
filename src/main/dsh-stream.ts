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
export type CountedTokens = TurnTokens & { inputTokens: number; outputTokens: number; totalTokens: number }
export function dshTokens(value: unknown): CountedTokens | undefined {
  if (!value || typeof value !== 'object') return
  const u = value as Record<string, unknown>
  if (!count(u.inputTokens) || !count(u.outputTokens)) return
  const cached = [u.cacheReadTokens, u.cacheWriteTokens].filter(count).reduce((n, v) => n + v, 0)
  const input = count(u.totalTokens) && u.totalTokens >= u.inputTokens + u.outputTokens
    ? u.totalTokens - u.outputTokens : u.inputTokens + cached
  // 일부 단계의 마지막 알림은 측정값 대신 모두 0을 채운다. 앞서 측정한 값과 ACP 집계를 유지한다.
  if (!count(input + u.outputTokens) || input + u.outputTokens === 0) return
  return {
    inputTokens: input, outputTokens: u.outputTokens, totalTokens: input + u.outputTokens,
    ...(cached && cached <= input && { cachedTokens: cached }),
    ...(count(u.reasoningTokens) && u.reasoningTokens > 0 && u.reasoningTokens <= u.outputTokens && { thoughtTokens: u.reasoningTokens }),
  }
}

// 실시간 알림과 저장된 프레임에 같은 합산 규칙을 적용한다.
export function mergeDshTokens(previous: CountedTokens | undefined, next: CountedTokens) {
  if (!previous) return next
  const totalTokens = previous.totalTokens + next.totalTokens
  if (!count(totalTokens)) return
  const cachedTokens = (previous.cachedTokens ?? 0) + (next.cachedTokens ?? 0)
  const thoughtTokens = (previous.thoughtTokens ?? 0) + (next.thoughtTokens ?? 0)
  return {
    inputTokens:previous.inputTokens + next.inputTokens,
    outputTokens:previous.outputTokens + next.outputTokens,
    totalTokens, ...(cachedTokens && { cachedTokens }), ...(thoughtTokens && { thoughtTokens }),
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
    if (!finished && live.rate !== undefined) stale = setTimeout(() => publish({ ...live, rate: undefined }), 1500)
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
        if (!count(output + p.output) || at < (samples.at(-1)?.at ?? 0)) return
        revision = p.revision
        if (samples.length && at - samples.at(-1)!.at > 1500) samples = []
        samples = samples.filter(s => at - s.at <= 3000).slice(-128)
        const start = samples[0]
        samples.push({ at, output: p.output })
        const rate = start && at - start.at >= 200 && p.output > start.output
          ? perSecond(p.output - start.output, at - start.at) : undefined
        publish({ phase, outputTokens: output + p.output, estimated: true, rate })
      } else if (p.kind === 'end' && active) {
        // 취소된 시도에는 seq 자체가 없다. 손상된 값은 종료로 확정하지 않는다.
        if (p.seq !== undefined && (!count(p.seq) || p.seq <= seq)) return
        revision = p.revision
        active = false
        if (count(p.seq)) {
          seq = p.seq
          const u = dshTokens(p.usage)
          const tokens = u?.outputTokens ?? (count(p.output) ? p.output : samples.at(-1)?.output ?? 0)
          const combined = u && mergeDshTokens(usage, u)
          if (!count(output + tokens) || (u && !combined)) {
            estimated = true
            publish({ phase:'waiting', outputTokens:output, estimated }, true)
            return
          }
          output += tokens
          if (u) usage = combined
          else estimated = true
          if (count(p.at) && count(p.first) && p.at - p.first >= 100 && count(duration + (p.at - p.first)) && tokens > 0) {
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
