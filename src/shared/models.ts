import type { ModelChoice } from './types'

export type ModelSettings = { hidden: Record<string, string[]> }

// 초기화 메시지에는 목록의 별칭 대신 실제 모델 이름이 올 수 있다.
export function findModel(models: ModelChoice[], model: string | null) {
  return models.find((m) => m.value === model) ?? models.find((m) => m.resolvedModel === model || m.value.replace(/\[.*\]$/, '') === model)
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
