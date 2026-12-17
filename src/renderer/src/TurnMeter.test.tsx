import { test, expect } from 'vitest'
import { countTokens } from 'gpt-tokenizer/encoding/o200k_base'
import { renderToStaticMarkup } from 'react-dom/server'
import type { SessionView } from '../../shared/types'
import { textCounter } from './token-counter'
import { visibleTurn, recentRate, TurnMeter } from './TurnMeter'

test('한글과 이모지 경계에서 부분 토큰을 합산하지 않고 전체 텍스트와 일치시킨다', () => {
  const count = textCounter()
  const prompt = '테스트'
  let output = ''
  for (const part of ['안녕', '하세요', ' 👩', '‍💻', '\n', '<|endoftext|>', ' Korean code']) {
    output += part
    const n = count({ prompt, output })
    expect(n.outputTokens).toBe(countTokens(output, { disallowedSpecial: new Set<string>() }))
    expect(n.totalTokens).toBe(n.inputTokens + n.outputTokens)
  }
  expect(count({ prompt: '새 대화', output: '' }).outputTokens).toBe(0)
})

test('현재 요청의 표시된 텍스트만 센다. 이전 요청과 도구, 이미지는 빼고 여러 답변을 잇는다', () => {
  expect(visibleTurn([
    { kind: 'user', id: 'a', text: '이전' }, { kind: 'assistant', id: 'b', text: '지난 답변' },
    { kind: 'user', id: 'c', text: '현재' }, { kind: 'assistant', id: 'd', text: '첫 조각' },
    { kind: 'note', id: 'e', text: '도구 결과' }, { kind: 'assistant', id: 'f', text: '', picture: 'attachment:key' },
    { kind: 'assistant', id: 'g', text: '끝' },
  ], 'c')).toEqual({ prompt: '현재', output: '첫 조각\n\n끝' })
  expect(visibleTurn([], 'a')).toBeNull()
})

test('충분한 표본이 쌓여야 속도를 표시하고 출력이 멎으면 지운다', () => {
  const samples = [{ at: 1000, tokens: 12 }, { at: 1800, tokens: 20 }]
  expect(recentRate(samples, 2000)).toBe(10)
  expect(recentRate(samples, 3400)).toBeNull()
  expect(recentRate(samples.slice(1), 1850)).toBeNull()
})

test('에이전트 보고 시 추정과 바뀌고 캐시와 추론은 세부 설명에만 덧붙인다', () => {
  const view = { entries: [], state: 'idle', turnUsage: { inputTokens: 20500, outputTokens: 1000, totalTokens: 21500, cachedTokens: 500, thoughtTokens: 200 } } as unknown as SessionView
  const html = renderToStaticMarkup(<TurnMeter id="a" view={view} />)
  expect(html).toContain('21,500 토큰')
  expect(html).toContain('캐시 500 포함')
  expect(html).toContain('CLI 보고')
  expect(html).not.toContain('텍스트 추정')
})
