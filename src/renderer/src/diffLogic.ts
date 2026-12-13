import type { DiffLine, FileDiff } from '../../shared/types'

// 줄을 보여 줄 수 없을 때의 안내. 보여 줄 줄이 있으면 null
export function diffMessage(diff: FileDiff): string | null {
  if (diff.status === 'gone') return '지금은 변경된 파일이 아닙니다.'
  if (diff.status === 'folder') return '새 폴더입니다. 안의 파일은 따로 보여 주지 않습니다.'
  if (diff.status === 'binary') return '바이너리 파일이라 내용을 보여 주지 않습니다.'
  if (diff.lines.length === 0) return '바뀐 줄이 없습니다. 권한만 바뀌었거나 빈 파일입니다.'
  return null
}

export function diffCounts(lines: DiffLine[]): { added: number; deleted: number } {
  let added = 0
  let deleted = 0
  for (const l of lines) {
    if (l.kind === 'add') added++
    else if (l.kind === 'del') deleted++
  }
  return { added, deleted }
}
