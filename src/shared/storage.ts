export type RecordGroup = 'drafts' | 'turns'
export type StorageState = Record<RecordGroup, { encrypted: boolean; incomplete: boolean; legacy: number }>
export type Transfer = { moved: number; skipped: number; failed: number }
export type StorageAction = boolean | 'import'
