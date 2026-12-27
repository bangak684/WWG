// 보관한 세션. 목록에서 숨기고 ARCHIVE_DAYS일 뒤에 기록을 지운다
export const ARCHIVE_DAYS = 14
const DAY = 86_400_000

// dir은 세션이 도는 폴더(기록을 찾는 자리)다
export type Archived = { sessionId: string; agent: string; dir: string; title: string; archivedAt: number }

export function isArchived(v: unknown): v is Archived {
  const a = v as Record<string, unknown> | null
  return typeof a === 'object' && a !== null && !Array.isArray(a) &&
    [a.sessionId, a.agent, a.dir].every(field => typeof field === 'string' && !!field.trim() && !field.includes('\0')) &&
    typeof a.title === 'string' && typeof a.archivedAt === 'number' && Number.isSafeInteger(a.archivedAt) &&
    a.archivedAt >= 0 && a.archivedAt <= 8.64e15
}

export const isExpired = (archivedAt: number, now: number): boolean => now - archivedAt >= ARCHIVE_DAYS * DAY
export const daysLeft = (archivedAt: number, now: number): number => Math.max(0, Math.ceil((archivedAt + ARCHIVE_DAYS * DAY - now) / DAY))
