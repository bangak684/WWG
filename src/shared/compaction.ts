import { formatTokens } from './usage'

// 자동 압축 설정. null은 끔. 다음 글을 보내기 직전에 따진다
export type CompactSettings = {
  maxTokens: number | null // 컨텍스트가 이 길이에 닿았으면 압축한다
  idleMinutes: number | null // 마지막 응답 뒤 이만큼 쉬어 프롬프트 캐시가 식었으면 압축한다
}
export type CompactReason = 'length' | 'idle'

export const DEFAULT_COMPACT: CompactSettings = { maxTokens: 400_000, idleMinutes: null }
// 종전 기본값만 이관한다. 이후 사용자가 직접 선택한 길이나 끄기 설정은 보존한다.
export function upgradeCompact(s: CompactSettings): CompactSettings {
  return s.maxTokens === 100_000 && s.idleMinutes === 60 ? { ...DEFAULT_COMPACT } : s
}
// 시스템 프롬프트와 도구 설명만으로 2만~3만 토큰이라, 그 근처로 잡으면 압축해도 줄지 않아 글마다 압축하게 된다
export const MIN_MAX_TOKENS = 50_000
export const MAX_MAX_TOKENS = 2_000_000
export const MAX_IDLE_MINUTES = 1440
// 이보다 짧은 대화는 캐시 없이 다시 보내도 싸서, 쉬었다고 압축하지 않는다
export const IDLE_MIN_TOKENS = 40_000
// 압축해도 길이가 안 줄 수 있다(다시 붙는 파일 등). 압축 직후보다 이만큼 늘기 전에는 다시 압축하지 않아 글마다 압축하는 일을 막는다
export const COMPACT_GROWTH = 10_000

const intIn = (v: unknown, min: number, max: number) => v === null || (Number.isInteger(v) && (v as number) >= min && (v as number) <= max)

export function isCompactSettings(v: unknown): v is CompactSettings {
  const s = v as Record<string, unknown> | null
  return typeof s === 'object' && s !== null && 'maxTokens' in s && 'idleMinutes' in s && intIn(s.maxTokens, MIN_MAX_TOKENS, MAX_MAX_TOKENS) && intIn(s.idleMinutes, 1, MAX_IDLE_MINUTES)
}

export const idleLong = (settings: CompactSettings, idleMs: number): boolean => settings.idleMinutes !== null && idleMs > settings.idleMinutes * 60_000

// floor: 마지막 압축 직후의 길이. 이번 앱 실행에서 압축한 적이 없으면 null
export function compactReason(settings: CompactSettings, now: { tokens: number; idleMs: number; floor: number | null }): CompactReason | null {
  if (now.floor !== null && now.tokens < now.floor + COMPACT_GROWTH) return null
  if (settings.maxTokens !== null && now.tokens >= settings.maxTokens) return 'length'
  return idleLong(settings, now.idleMs) && now.tokens >= IDLE_MIN_TOKENS ? 'idle' : null
}

const WHY: Record<CompactReason, string> = { length: '최대 길이를 넘어 ', idle: '오래 쉬어 캐시가 식어서 ' }

// 대화에 남기는 한 줄. reason이 없으면 Claude Code가 스스로 압축한 것이다
export function compactNote(reason: CompactReason | null, before: number, after: number | undefined): string {
  const size = after === undefined ? `압축 전 ${formatTokens(before)} 토큰` : `${formatTokens(before)} → ${formatTokens(after)} 토큰`
  return `${reason ? WHY[reason] : ''}대화를 압축했습니다 (${size})`
}
