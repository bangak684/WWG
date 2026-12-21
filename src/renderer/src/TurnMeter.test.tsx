import { outputSpeed, recentRate } from '../../shared/output-speed'
import { test, expect, vi } from 'vitest'
import { countTokens } from 'gpt-tokenizer/encoding/o200k_base'
import { renderToStaticMarkup } from 'react-dom/server'
import type { SessionView } from '../../shared/types'
import { textCounter } from './token-counter'
import { visibleTurn, measuring, TurnMeter } from './TurnMeter'
import { Rail } from './Rail'
import { SubagentPanel } from './SubagentPanel'

vi.mock('./Settings', () => ({}))

const harnessView = (patch: Partial<SessionView> = {}): SessionView => ({
  key: 'child', agent: 'deepseek', sessionId: 'child', title: '점검', dir: '/tmp', provider: null, model: null, effort: null, effortChoices: [],
  state: 'running', entries: [], pending: [], streamingText: '', tasks: [], git: null, turnId: 'turn',
  contextPercent: null, permissionMode: null, allowRules: [], usage: null, summary: { goal: null, todos: [], todoDone: 0, todoTotal: 0 },
  turnLive: { phase: 'reasoning', estimated: true, outputTokens: 1632, rate: 37.4 },
  ...patch,
})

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

test('DeepSeek는 본문 도착 전에도 추론과 도구 호출의 실시간 출력을 표시하고 별도 화면 추정을 멈춘다', () => {
  const view = harnessView()
  expect(measuring(view)).toBe(false)
  const html = renderToStaticMarkup(<TurnMeter id="turn" view={view} />)
  for (const label of ['추론 중', '출력 약 1,632 토큰', '37.4 토큰/초', '하네스 추정']) expect(html).toContain(label)
  expect(html).not.toMatch(/속도 측정 대기|첫 출력 대기|토큰 계산 중|화면 추정/)
  const tool = harnessView({ turnLive: { phase: 'tool', estimated: true, outputTokens: 1650 },
    turnUsage: { inputTokens: 200, outputTokens: 800, totalTokens: 1000 }, turnUsageInterim: true })
  const step = renderToStaticMarkup(<TurnMeter id="turn" view={tool} compact />)
  for (const label of ['도구 호출 준비 중', '출력 약 1,650 토큰', '완료된 단계', '합계 1,000 토큰']) expect(step).toContain(label)
  expect(step).not.toMatch(/2,450|2,650|속도 측정 대기/)
})

test('하네스는 대기 중에 지난 속도를 숨기고 완료 시 최종 보고와 평균 속도를 남긴다', () => {
  const render = (view: SessionView) => renderToStaticMarkup(<TurnMeter id="turn" view={view} />)
  const waiting = render(harnessView({ state: 'requires_action' }))
  expect(waiting).toContain('승인 대기')
  expect(waiting).not.toContain('토큰/초')
  const done = render(harnessView({ state: 'idle', turnLive: { phase: 'done', outputTokens: 1632, estimated: true, average: 36.2 },
    turnUsage: { inputTokens: 200, outputTokens: 1600, totalTokens: 1800 }, turnUsageInterim: false }))
  for (const label of ['CLI 보고', '출력 1,600', '합계 1,800 토큰', '평균 약 36.2 토큰/초']) expect(done).toContain(label)
  expect(done).not.toMatch(/1,632|하네스 추정|속도 측정 대기/)
})

test('직접 연 하위 대화와 위임 세션의 토큰을 각각 표시하고 부모 사용량과 섞지 않는다', ({ onTestFinished }) => {
  vi.stubGlobal('localStorage', { getItem: () => null })
  onTestFinished(() => { vi.unstubAllGlobals() })
  const child = harnessView({ parentKey: 'parent', subagent: true })
  const panel = renderToStaticMarkup(<SubagentPanel view={child} cli="DeepSeek Harness" onClose={vi.fn()} onOpenMain={vi.fn()} />)
  expect(panel).toContain('turn-compact')
  expect(panel).toContain('출력 약 1,632 토큰')
  expect(panel).not.toContain('첫 응답을 기다리는 중')
  const parent = harnessView({ key: 'parent', agent: 'claude', turnLive: undefined, subagents: [
    { key: child.key, title: child.title, agent: child.agent, startedAt: 1, state: child.state, sessionId: child.sessionId, turnLive: child.turnLive },
    { key: 'tool:2', title: '위임', agent: 'deepseek', state: 'idle', startedAt: 2, sessionId: '2',
      turnUsage: { inputTokens: 510, outputTokens: 230, totalTokens: 740 } },
  ] })
  const rail = renderToStaticMarkup(<Rail view={parent} clis={[]} hidden={[]} mode="summary" onMode={vi.fn()} onResult={vi.fn()}
    modelState={{ models: [], status: null, failed: false, retry: vi.fn() }} />)
  expect(rail.match(/class="subagent-tokens"/g)).toHaveLength(2)
  for (const label of ['출력 약 1,632 토큰', '37.4 토큰/초', '합계 740 토큰']) expect(rail).toContain(label)
  expect(rail.split('data-section="info"').at(-1)).not.toMatch(/1,632|740/)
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

test('Codex는 본문 속도, 도구 대기 중 구간 평균과 짧은 응답의 요청 평균을 구분한다', () => {
  const live = { source: 'codex' as const, estimated: true, outputTokens: 50, average: 41 }
  const render = (view: SessionView) => renderToStaticMarkup(<TurnMeter id="turn" view={view} />)
  const view = harnessView({ agent: 'codex', turnLive: { ...live, phase: 'answer', rate: 52.4, trend: [38, 52.4] } })
  expect(measuring(view)).toBe(false)
  const output = render(view)
  for (const label of ['Codex 답변 추정', '52.4 토큰/초', 'output-trend']) expect(output).toContain(label)
  expect(output).not.toMatch(/속도 측정 대기|하네스 추정|화면 추정/)
  const pending = render({ ...view, turnLive: { ...live, phase: 'tool' } })
  expect(pending).toContain('도구 실행 중')
  expect(pending).toContain('평균 약 41 토큰/초')
  const done = render({ ...view, state: 'idle', turnLive: { ...live, phase: 'done', average: 2.1, averageScope: 'request' },
    turnUsage: { inputTokens: 200, outputTokens: 5, totalTokens: 205 } })
  expect(done).toContain('요청 평균 약 2.1 토큰/초')
  expect(done).toContain('출력 5')
  expect(done).not.toMatch(/Codex 답변 추정|출력 약 50|속도 측정 대기/)
})

test('일반 CLI의 본문 추정과 짧은 응답의 요청 평균도 구분한다', () => {
  const view = harnessView({ agent: 'claude', turnLive: { source: 'cli', phase: 'answer', estimated: true, outputTokens: 19, rate: 13.2 } })
  const render = (v: SessionView) => renderToStaticMarkup(<TurnMeter id="turn" view={v} />)
  const running = render(view)
  expect(running).toContain('CLI 답변 추정')
  expect(running).toContain('13.2 토큰/초')
  expect(running).not.toContain('하네스')
  const done = render({ ...view, state: 'idle', turnLive: undefined, turnStartedAt: 1500,
    health: { connection: 'connected', lastSignalAt: 3500, finishedAt: 3500 },
    turnUsage: { inputTokens: 16, outputTokens: 3, totalTokens: 19 } })
  expect(done).toContain('요청 평균 약 1.5 토큰/초')
  expect(done).not.toContain('속도 측정 대기')
})
