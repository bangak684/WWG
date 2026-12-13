import type { PermissionModeChoice, RequestAnswer } from '../shared/types'

// bypassPermissions와 dontAsk는 일부러 뺐다
export const MODES = ['default', 'acceptEdits', 'plan', 'auto'] as const

export function isMode(v: unknown): v is PermissionModeChoice {
  return (MODES as readonly unknown[]).includes(v)
}

export function isAnswer(v: unknown): v is RequestAnswer {
  if (typeof v !== 'object' || v === null) return false
  const a = v as { kind?: unknown; answers?: unknown }
  if (a.kind === 'allow' || a.kind === 'allowAlways' || a.kind === 'deny') return true
  if (a.kind !== 'answers' || typeof a.answers !== 'object' || a.answers === null) return false
  return Object.values(a.answers).every((x) => typeof x === 'string' || (Array.isArray(x) && x.every((y) => typeof y === 'string')))
}
