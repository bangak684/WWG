import type { OpenOptions, PermissionModeChoice, RequestAnswer } from '../shared/types'

export function isEffort(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 32 && !!value.trim() && !/[\r\n\u0000\u2028\u2029]/.test(value)
}

// SDK의 원시 모드는 받지 않는다. 높은 권한은 SessionManager에서 대상 확인을 거친다.
export const MODES = ['default', 'acceptEdits', 'plan', 'auto', 'readOnly', 'autoApprove', 'fullAccess', 'allowAll'] as const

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

export function isOpenOptions(v: unknown): v is OpenOptions | undefined {
  if (v === undefined) return true
  if (typeof v !== 'object' || v === null || Object.getPrototypeOf(v) !== Object.prototype) return false
  const o = v as Record<string, unknown>
  if ('worktreeOf' in o) return Object.keys(o).length === 1 && typeof o.worktreeOf === 'string' && !!o.worktreeOf
  return Object.keys(o).every((k) => k === 'worktree') && (o.worktree === undefined || typeof o.worktree === 'boolean')
}
