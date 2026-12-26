export type ReleaseChannel = 'stable' | 'test'
export type UpdateChannel = ReleaseChannel | 'git'

export function isUpdateChannel(value: unknown): value is UpdateChannel {
  return value === 'stable' || value === 'test' || value === 'git'
}

export type AppUpdate = {
  channel: UpdateChannel
  phase: 'disabled' | 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'restarting' | 'error'
  checkedAt?: number
  installedCommit?: string
  commit?: string
  progress?: string
  version?: string
  size?: number // 전체 ZIP 크기(바이트)
  // 차등 패치가 실패하면 전체 ZIP도 받을 수 있다. 실제 전송량과 적용 방식은 알 수 없다.
  delta?: { size: number; savingsPercent: number }
  issue?: string
}

export function canSwitchUpdateChannel(phase: AppUpdate['phase']) {
  return ['idle', 'checking', 'current', 'available', 'error'].includes(phase)
}
