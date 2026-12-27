import { isArchived, type Archived } from '../shared/archive'
import { readFileSync } from 'node:fs'
import { jsonRevision, saveJson } from './json-file'

export type ArchiveStore = { all(): Archived[]; has(sessionId: string): boolean; add(record: Archived): void; take(sessionId: string): Archived | undefined }

function isFile(v: unknown): v is { sessions: Archived[] } {
  const rows = (v as { sessions?: unknown } | null)?.sessions
  // 날짜가 다른 중복 항목을 먼저 만료된 쪽으로 해석하지 않는다.
  return Array.isArray(rows) && rows.every(isArchived) && new Set(rows.map(r => r.sessionId)).size === rows.length
}

// 보관한 세션의 목록. 파일 내용: {"sessions": [...]}
export function createArchive(file: string): ArchiveStore {
  let sessions: Archived[] = []
  let revision: string | undefined
  const all = (): Archived[] => {
    try {
      const current = jsonRevision(file)
      if (current !== revision) {
        const data: unknown = current ? JSON.parse(readFileSync(file, 'utf8')) : { sessions:[] }
        if (!isFile(data)) throw new Error()
        sessions = data.sessions
        revision = current
      }
      return sessions
    } catch {
      // 보관 목록이 손상된 동안은 이전 목록에만 근거해 만료된 대화를 지우지 않는다.
      revision = undefined
      return []
    }
  }
  const save = (next: Archived[]) => {
    if (!isFile({ sessions:next }) || revision === undefined || revision !== jsonRevision(file)) throw new Error('보관 목록을 확인할 수 없어 기존 파일을 유지했습니다.')
    saveJson(file, { sessions:next })
    sessions = next
    revision = jsonRevision(file)
  }
  return {
    all,
    has: (sessionId) => all().some((s) => s.sessionId === sessionId),
    add: (record) => save([...all().filter((s) => s.sessionId !== record.sessionId), record].sort((a, b) => b.archivedAt - a.archivedAt)),
    take(sessionId) {
      const found = all().find((s) => s.sessionId === sessionId)
      if (found) save(sessions.filter((s) => s !== found))
      return found
    },
  }
}
