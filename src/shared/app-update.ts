export type AppUpdate = {
  phase: 'disabled' | 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'restarting' | 'error'
  checkedAt?: number
  version?: string
  size?: number
  issue?: string
}
