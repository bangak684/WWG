export type SubagentChoice = { enabled?: boolean; role: string; model: string }
export type SubagentSettings = {
  mode: 'off' | 'request' | 'active'
  limit: number
  agents: Record<string, SubagentChoice>
}
export const DEFAULT_SUBAGENTS: SubagentSettings = { mode: 'request', limit: 3, agents: {} }
export const MAX_ROLE_LENGTH = 120
export const SUBAGENT_LIMITS = [1, 2, 3, 4, 5, 6]

export function subagentChoice(settings: SubagentSettings, id: string): SubagentChoice {
  // agents.json에는 constructor처럼 객체의 속성과 겹치는 id도 올 수 있다.
  return Object.hasOwn(settings.agents, id) ? settings.agents[id] : { role: '', model: '' }
}

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && Object.getPrototypeOf(v) === Object.prototype
const line = (v: unknown): v is string => typeof v === 'string' && !/[\r\n\u2028\u2029]/.test(v)

export function isSubagentSettings(v: unknown): v is SubagentSettings {
  return record(v) && (v.mode === 'off' || v.mode === 'request' || v.mode === 'active') &&
    typeof v.limit === 'number' && SUBAGENT_LIMITS.includes(v.limit) &&
    record(v.agents) && Object.values(v.agents).every((row) =>
      record(row) && (row.enabled === undefined || typeof row.enabled === 'boolean') &&
      line(row.role) && row.role.length <= MAX_ROLE_LENGTH && line(row.model))
}
