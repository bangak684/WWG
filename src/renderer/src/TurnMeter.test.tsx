import { test, expect } from 'vitest'
import { countTokens } from 'gpt-tokenizer/encoding/o200k_base'
import { renderToStaticMarkup } from 'react-dom/server'
import type { SessionView } from '../../shared/types'
import { textCounter } from './token-counter'
import { visibleTurn, measuring, outputSpeed, recentRate, TurnMeter } from './TurnMeter'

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

test('CLI가 먼저 응답해도 출력이 이어지는 동안 텍스트 추정과 속도 계산을 유지한다', () => {
  const view = { state:'running', entries:[], turnUsageInterim:true, turnUsage:{inputTokens:45,outputTokens:5,totalTokens:50} } as unknown as SessionView
  expect(measuring(view)).toBe(true)
  const html = renderToStaticMarkup(<TurnMeter id="a" view={view} />)
  expect(html).toContain('화면에 출력된 토큰')
  expect(html).toContain('첫 출력 대기')
  expect(html).toContain('CLI 중간 보고')
  expect(html).toContain('합계 50 토큰')
  expect(measuring({...view,state:'idle',turnUsageInterim:false})).toBe(false)
  expect(measuring({...view,state:'idle',turnUsageInterim:false,turnUsage:{inputTokens:45,outputTokens:null,totalTokens:null}})).toBe(true)
})

test('답변 속도는 새 출력만 표본에 넣고 도구 대기 구간과 긴 멈춤을 뺀다', () => {
  const observe = outputSpeed()
  expect(observe(10,1000)?.rate).toBeNull()
  expect(observe(14,1400)?.rate).toBeNull()
  expect(observe(15,1500)).toMatchObject({rate:10,average:10,trend:[10]})
  expect(observe(15,1600)).toBeNull()
  expect(observe(25,2000)).toMatchObject({rate:15,average:15})
  expect(observe(28,10000)).toEqual({rate:null,trend:[],average:15})
  expect(observe(40,10600)).toMatchObject({rate:20,average:16.9})
  expect(observe(39,10700)?.rate).toBeNull()
})

test('협업 결과 정리 중에는 첫 응답과 다음 요청을 섞지 않는다', () => {
  expect(visibleTurn([
    {id:'p',kind:'assistant',text:'계획'}, {id:'t',kind:'note',text:'결과 정리'},
    {id:'a',kind:'assistant',text:'최종 응답'}, {id:'u',kind:'user',text:'다음 요청'}, {id:'b',kind:'assistant',text:'그 다음 응답'},
  ],'t')).toEqual({prompt:'',output:'최종 응답'})
})
