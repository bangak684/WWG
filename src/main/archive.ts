import { isArchived, type Archived } from '../shared/archive'
import { loadJson, saveJson } from './json-file'

export type ArchiveStore = { all(): Archived[]; has(sessionId: string): boolean; add(record: Archived): void; take(sessionId: string): Archived | undefined }

const isFile = (v: unknown): v is { sessions: Archived[] } => Array.isArray((v as { sessions?: unknown } | null)?.sessions) && (v as { sessions: unknown[] }).sessions.every(isArchived)

// 보관한 세션의 목록. 파일 내용: {"sessions": [...]}
export function createArchive(file: string): ArchiveStore {
  let sessions = loadJson(file, isFile, { sessions: [] }).sessions
  const save = (next: Archived[]) => {
    sessions = next
    saveJson(file, { sessions })
  }
  return {
    all: () => sessions,
    has: (sessionId) => sessions.some((s) => s.sessionId === sessionId),
    add: (record) => save([...sessions.filter((s) => s.sessionId !== record.sessionId), record].sort((a, b) => b.archivedAt - a.archivedAt)),
    take(sessionId) {
      const found = sessions.find((s) => s.sessionId === sessionId)
      if (found) save(sessions.filter((s) => s !== found))
      return found
    },
  }
}
