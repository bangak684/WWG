// 여러 세션을 함께 돌릴 때의 설정
export type NotifyLevel = 'all' | 'requests' | 'off' // requests: 승인·질문·오류처럼 확인이 필요한 일만
export type SleepMode = 'system' | 'display' | 'off'
export type MultiSettings = {
  fileCheckpoints?: boolean // 이전 버전의 설정에서는 켠다.
  sleepMode?: SleepMode // 기존 설정에 없으면 실행 중인 동안 Mac만 깨어 있게 한다.
  notify: NotifyLevel
  groups: boolean // 목록 맨 위에 "확인 필요"와 "작업 중" 묶음을 보인다
  worktree: boolean // 새 세션을 기본으로 워크트리에서 연다
  archiveDays: number | null // 이만큼 쓰지 않은 세션을 보관한다. null은 끔
}
export const DEFAULT_MULTI: MultiSettings = { notify: 'all', groups: true, worktree: false, archiveDays: null }
export const ARCHIVE_STEPS = [7, 14, 30, 90]
export const MAX_ARCHIVE_DAYS = 365

export function isMultiSettings(v: unknown): v is MultiSettings {
  const s = v as Record<string, unknown> | null
  return (
    typeof s === 'object' && s !== null &&
    (s.fileCheckpoints === undefined || typeof s.fileCheckpoints === 'boolean') &&
    (s.notify === 'all' || s.notify === 'requests' || s.notify === 'off') &&
    (s.sleepMode === undefined || s.sleepMode === 'system' || s.sleepMode === 'display' || s.sleepMode === 'off') &&
    typeof s.groups === 'boolean' && typeof s.worktree === 'boolean' &&
    (s.archiveDays === null || (Number.isInteger(s.archiveDays) && (s.archiveDays as number) >= 1 && (s.archiveDays as number) <= MAX_ARCHIVE_DAYS))
  )
}

export const notifies = (level: NotifyLevel, kind: 'request' | 'done' | 'error'): boolean => level === 'all' || (level === 'requests' && kind !== 'done')
