import { expect, test } from 'vitest'
import { questionsOf, searchQuestions, questionWindow, readQuotes, quoteText, writeQuotes } from './conversation'
import type { Entry } from '../../shared/types'

test('목차는 숨긴 질문, 이미지와 한글 답변도 찾고 도구 원문은 검색하지 않는다', () => {
  const entries: Entry[] = Array.from({ length: 504 }, (_, i) => ({ kind: 'user', id: 'u'+i, text: '내 질문 ' + i }))
  entries.splice(2, 0, { kind: 'assistant', id: 'a', text: '건너뛴 답변 ABC' }, { kind: 'tool', id: 't', name: 'run', input: '숨김' })
  entries.push({ kind: 'user', text: '', images: 2, id: 'im' })
  const rows = questionsOf(entries)
  expect(rows).toHaveLength(505)
  expect(searchQuestions(rows, '답변 abc'.normalize('NFD'))[0].row.id).toBe('u1')
  expect(searchQuestions(rows, '숨김')).toEqual([])
  expect(rows.at(-1)?.title).toContain('2장')
  expect(questionWindow(entries, 2)).toEqual({ first: 'u0', end: 200 })
  expect(questionWindow(entries, 488).end).toBeUndefined()
})

test('인용 추가, 개별 제거, 복원 모두 작성한 본문과 줄바꿈을 유지한다', () => {
  const old = '아직 쓰는 글\\n  > 내용\n'
  const quote = '답변 중\n\n추가 문장'
  const first = quoteText(old, quote)
  expect(quoteText(first,quote)).toBe(first)
  const { quotes, body } = readQuotes(quoteText(first,'두 번째'))
  expect(quotes).toEqual([quote, '두 번째'])
  expect(body).toBe(old)
  expect(writeQuotes(quotes.slice(0,1),body)).toBe(first)
  expect(readQuotes('> 인용\n> 평범한 본문').quotes).toEqual([])
  expect(() => quoteText('', 'a'.repeat(8001))).toThrow('8,000자')
  expect(() => quoteText(writeQuotes(['a','b','c','d'], ''),'e')).toThrow('네 부분')
})
