import type { PermissionModeChoice } from '../shared/types'
import { autoGate, type Gate } from './approval'

type Json = Record<string, unknown>
const object = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const objects = (v: unknown) => Array.isArray(v) ? v.filter(object) : []
export type AcpModes = { current: string; available: { id: string; name: string }[]; configId?: string }

// configOptions에는 모드와 별개의 collaboration_mode도 있다. 권한용 필드만 읽는다.
export function modesOf(result: unknown): AcpModes | null {
  if (!object(result)) return null
  const config = objects(result.configOptions).find(c => c.id === 'mode' && c.type === 'select')
  if (config && typeof config.currentValue === 'string') {
    const available = objects(config.options).flatMap(group => Array.isArray(group.options) ? objects(group.options) : [group])
      .flatMap(m => typeof m.value === 'string' && m.value ? [{ id:m.value, name:String(m.name ?? m.value) }] : [])
    if (available.length) return { current: config.currentValue, available, configId: 'mode' }
  }
  if (!object(result.modes)) return null
  const available = objects(result.modes.availableModes)
    .flatMap(m => typeof m.id === 'string' && m.id ? [{ id:m.id, name:String(m.name ?? m.id) }] : [])
  const current = typeof result.modes.currentModeId === 'string' ? result.modes.currentModeId : available[0]?.id ?? ''
  return available.length ? { current, available } : null
}

const planOf = (m: AcpModes | null) => m?.available.find(x => /^(?:plan|plan-mode|계획)$/i.test(x.id) || /^(?:plan|계획)(?: 모드| mode)?$/i.test(x.name))
export const hasPlanMode = (m: AcpModes | null) => !!planOf(m)
const codexModes = { readOnly:'read-only', default:'workspace-write', autoApprove:'agent', fullAccess:'agent-full-access' } as const
const allOnce: Gate = async () => ({decision:'allow',by:'rule',note:'모두 승인 · 이번 요청만 허용'})

// 인스턴스 하나는 ACP 프로세스 하나에 속한다. 다른 대화나 agents.json에는 쓰지 않는다.
export class AcpPermissions {
  private modes: AcpModes | null = null
  private local: 'default' | 'autoApprove' | 'allowAll' | undefined
  private previous?: string
  constructor(private agent: string, private preset?: Gate) {}

  read(result: unknown) {
    const modes = modesOf(result)
    if (modes) this.modes = modes
  }
  changed(id: string) {
    if (this.modes) this.modes = { ...this.modes, current: id }
  }
  get plan() { return hasPlanMode(this.modes) }
  private has(id: string) { return !!this.modes?.available.some(m => m.id === id) }
  private get codex() {
    return this.agent === 'codex' || (this.has('workspace-write') && this.has('agent-full-access'))
  }
  get choices(): PermissionModeChoice[] {
    if (this.codex) {
      return (Object.keys(codexModes) as (keyof typeof codexModes)[]).filter(key => this.has(codexModes[key]))
    }
    return ['default','autoApprove','allowAll',...(this.plan ? ['plan' as const] : [])]
  }
  get current(): PermissionModeChoice | null {
    if (this.codex) {
      const pair = Object.entries(codexModes).find(([,id]) => id === this.modes?.current)
      return pair ? pair[0] as PermissionModeChoice : null
    }
    if (this.modes && this.modes.current === planOf(this.modes)?.id) return 'plan'
    return this.local ?? (this.preset === autoGate ? 'autoApprove' : 'default')
  }
  get gate(): Gate | undefined {
    // Codex의 자동 검토와 풀 액세스는 Codex 자체가 처리한다.
    if (this.codex || this.current === 'plan') return undefined
    if (!this.local) return this.preset
    return this.local === 'allowAll' ? allOnce : this.local === 'autoApprove' ? autoGate : undefined
  }
  async set(mode: PermissionModeChoice, request: (method:string, params:Json) => Promise<unknown>, recheck = false) {
    if (mode === 'plan' && !this.plan) throw new Error('권한 모드는 그 에이전트의 설정에서 바꿉니다.')
    if (!this.choices.includes(mode)) throw new Error('이 CLI에서 지원하지 않는 권한 모드입니다.')
    let id: string | undefined
    if (this.codex) id = codexModes[mode as keyof typeof codexModes]
    else if (mode === 'plan') {
      if (this.current !== 'plan') this.previous = this.modes?.current
      id = planOf(this.modes)?.id
    } else if (this.current === 'plan') {
      id = this.previous ?? ['default','build','agent','ask'].find(value => this.has(value))
      if (!id || !this.has(id)) throw new Error('계획 모드를 종료할 기본 모드를 확인할 수 없습니다.')
    }
    const before = this.modes
    if (id && before && (recheck || before.current !== id)) {
      if (before.configId) {
        const response = await request('session/set_config_option', { configId:before.configId, value:id })
        const actual = modesOf(response)
        if (!actual || actual.current !== id) {
          if (actual) this.modes = actual
          throw new Error('CLI가 요청한 권한 모드를 확인하지 않았습니다.')
        }
        this.modes = actual
      } else {
        const response = await request('session/set_mode', { modeId:id })
        this.modes = modesOf(response) ?? (this.modes === before ? { ...before, current:id } : this.modes)
        if (this.modes?.current !== id) throw new Error('CLI가 요청한 권한 모드를 적용하지 않았습니다.')
      }
    }
    if (!this.codex) this.local = mode === 'allowAll' || mode === 'autoApprove' ? mode : 'default'
  }
}
