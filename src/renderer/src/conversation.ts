import type { Entry } from '../../shared/types'

export type QuestionRow = { id: string; at: number; number: number; title: string; replies: string[] }

export function questionsOf(entries: Entry[]) {
  const rows: QuestionRow[] = []
  for (const [at, entry] of entries.entries()) {
    if (entry.kind === 'user') {
      const { body } = readQuotes(entry.text)
      const title = (body.trim() || entry.text.trim() || (entry.images ? '첨부 이미지 ' + entry.images + '장' : '내용 없는 질문')).replace(/\s+/g, ' ')
      rows.push({ id: entry.id, at, number: rows.length + 1, title, replies: [] })
    } else if (entry.kind === 'assistant' && entry.text && rows.length) rows.at(-1)!.replies.push(entry.text)
  }
  return rows
}

export function searchQuestions(rows: QuestionRow[], text: string) {
  const query = text.normalize().trim().toLocaleLowerCase()
  return rows.flatMap(row => {
    if (!query || row.title.normalize().toLocaleLowerCase().includes(query))
      return [{ row, excerpt: '' }]
    for (const reply of row.replies) {
      const s = reply.normalize()
      const at = s.toLocaleLowerCase().indexOf(query)
      if (at < 0) continue
      return [{ row, excerpt: (at > 40 ? '…' : '') + s.slice(Math.max(0, at - 40), at + query.length + 60).replace(/\s+/g, ' ') }]
    }
    return []
  })
}

// 오래된 질문으로 바로 갈 때 전체 이력을 한 번에 DOM에 올리지 않는다.
export function questionWindow(entries: Entry[], at: number) {
  const start = Math.max(0, at - 10)
  return { first: entries[start]?.id, end: start + 200 < entries.length ? start + 200 : undefined }
}

const TAG = '> 인용\n'
export const MAX_QUOTE = 8000

// 텍스트로 직렬화하면 기존 암호화 초안과 CLI 대화 복원에서 인용 위치가 유지된다.
export function writeQuotes(quotes: string[], body: string) {
  return quotes.map(q => TAG + q.split('\n').map(line => '> ' + line).join('\n') + '\n\n').join('') + body
}

export function readQuotes(text: string) {
  const quotes: string[] = []
  let body = text
  while (body.startsWith(TAG) && quotes.length < 4) {
    const stop = body.indexOf('\n\n', TAG.length)
    if (stop === -1 || stop > MAX_QUOTE * 3 + TAG.length) break
    const block = body.slice(TAG.length, stop).split('\n')
    if (block.some(line => !line.startsWith('> '))) break
    quotes.push(block.map(line => line.slice(2)).join('\n'))
    body = body.slice(stop + 2)
  }
  return { quotes, body }
}

export function quoteText(text: string, quote: string) {
  const { quotes, body } = readQuotes(text)
  const next = quote.replace(/\r\n?/g, '\n').trim()
  if (!next || quotes.includes(next)) return text
  if (next.length > MAX_QUOTE) throw new Error('한 번에 8,000자까지 인용할 수 있습니다. 필요한 부분만 선택하세요.')
  if (quotes.length >= 4) throw new Error('한 번에 네 부분까지 인용할 수 있습니다.')
  return writeQuotes([...quotes, next], body)
}
