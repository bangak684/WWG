import type { DiffLine } from './types'

export const DIFF_LINE_LIMIT = 5000 // 이보다 긴 diff는 앞부분만 보여 준다

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

// `git diff` 한 파일 분량의 출력을 줄 단위로 해석한다. 머리말(diff --git, index, ---, +++)은 건너뛴다
export function parseDiff(out: string, limit = DIFF_LINE_LIMIT): { binary: boolean; lines: DiffLine[]; truncated: boolean } {
  const raw = out.split('\n')
  if (raw.at(-1) === '') raw.pop()
  const lines: DiffLine[] = []
  let binary = false
  let inHunk = false
  let oldNo = 0
  let newNo = 0
  for (const line of raw) {
    if (lines.length >= limit) return { binary, lines, truncated: true }
    const hunk = HUNK.exec(line)
    if (hunk) {
      inHunk = true
      oldNo = Number(hunk[1])
      newNo = Number(hunk[2])
      lines.push({ kind: 'hunk', text: line, oldNo: null, newNo: null })
      continue
    }
    if (line.startsWith('diff ')) {
      inHunk = false
      continue
    }
    if (!inHunk) {
      if (/^Binary files .* differ$/.test(line)) binary = true
      continue
    }
    const sign = line[0]
    const text = line.slice(1)
    if (sign === '+') lines.push({ kind: 'add', text, oldNo: null, newNo: newNo++ })
    else if (sign === '-') lines.push({ kind: 'del', text, oldNo: oldNo++, newNo: null })
    else if (sign === ' ') lines.push({ kind: 'ctx', text, oldNo: oldNo++, newNo: newNo++ })
    else if (sign === '\\') lines.push({ kind: 'note', text: line, oldNo: null, newNo: null })
  }
  return { binary, lines, truncated: false }
}
