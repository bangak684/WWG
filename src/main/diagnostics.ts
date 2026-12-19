import { areas, causes, causeOf, type Diagnostic } from '../shared/diagnostics'
import { loadJson, saveJson } from './json-file'

const LIMIT = 100
function valid(data: unknown): data is Diagnostic[] {
  return Array.isArray(data) && data.every((d) => Number.isSafeInteger(d?.at)
    && typeof d.area === 'string' && Object.hasOwn(areas, d.area)
    && typeof d.cause === 'string' && Object.hasOwn(causes, d.cause))
}
export function areaOf(channel: string): Diagnostic['area'] {
  if (/picture|stageImage/i.test(channel)) return 'image'
  if (/model|effort|agent/i.test(channel)) return 'models'
  if (/worktree|diff|git/i.test(channel)) return 'git'
  if (/open|sessions/i.test(channel)) return 'open'
  if (/send|answer|interrupt/i.test(channel)) return 'session'
  return 'settings'
}
export function diagnostics(file: string) {
  let rows = loadJson(file, valid, []).slice(0, LIMIT).map(({ at, area, cause }) => ({ at, area, cause }))
  return {
    list: () => rows,
    clear() {
      saveJson(file, [])
      rows = []
    },
    record(area: Diagnostic['area'], error: unknown) {
      const cause = causeOf(error instanceof Error ? error.message : String(error))
      rows = [{ at: Date.now(), area, cause }, ...rows.slice(0, LIMIT - 1)]
      // 디스크가 꽉 차도 원래 요청을 가로막지 않는다.
      try { saveJson(file, rows) } catch { /* 이번 실행에서만 표시 */ }
    },
  }
}
