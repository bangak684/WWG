import type { ModelChoice } from './types'

export type ModelSettings = { hidden: Record<string, string[]> }

// 초기화 메시지에는 목록의 별칭 대신 실제 모델 이름이 올 수 있다.
export function findModel(models: ModelChoice[], model: string | null) {
  return models.find((m) => m.value === model) ?? models.find((m) => m.resolvedModel === model || m.value.replace(/\[.*\]$/, '') === model)
}
// DeepSeek Harness가 준 [제공자, 모델] 식별자를 설정과 기록에는 그대로 두고 화면에서만 풀어 쓴다.
export function modelLabel(value?: string | null) {
  if (!value || !value.startsWith('[') || value.length > 512) return value
  try {
    const pair = JSON.parse(value)
    if (Array.isArray(pair) && pair.length === 2 && pair.every(s => typeof s === 'string' && s.trim() && !/[\0\r\n]/.test(s)))
      return pair.join(' / ')
  } catch { /* 일반 모델 이름은 원문을 쓴다. */ }
  return value
}

export const DEFAULT_MODELS: ModelSettings = { hidden: {} }

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && Object.getPrototypeOf(v) === Object.prototype

export function isModelSettings(v: unknown): v is ModelSettings {
  if (!record(v) || !record(v.hidden)) return false
  for (const [cli, values] of Object.entries(v.hidden)) {
    if (!cli || cli.length > 48 || !Array.isArray(values) || values.length > 1000) return false
    for (const value of values) {
      if (typeof value !== 'string' || !value.trim() || value.length > 512 || /[\r\n\u0000]/.test(value)) return false
    }
  }
  return true
}
