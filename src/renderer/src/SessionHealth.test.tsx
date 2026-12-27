import { renderToStaticMarkup } from 'react-dom/server'
import { test, expect } from 'vitest'
import type { SessionView } from '../../shared/types'
import { averageSpeed, QUIET_AFTER_MS } from '../../shared/session-health'
import { sessionStatus, healthReport, healthRows, ConnectionStatus } from './SessionHealth'

const fixture = (over: Partial<SessionView> = {}): SessionView => ({
  key: 'private-id', agent: 'custom-with-private-token', dir: '/private/dir', sessionId: 'private-session', title: 'private-title', model: 'private-model',
  state: 'running', provider: 'private-name', entries: [{ kind: 'assistant', id: 'a', text: 'private-response' }], pending: [], tasks: [],
  health: { connection: 'connected', connectedAt: 10, lastSignalAt: 2000, phase: 'reasoning' }, turnStartedAt: 1000,
  streamingText: 'private-stream', git: null, effort: null, effortChoices: [], contextPercent: null, permissionMode: null,
  allowRules: [], usage: null, summary: { goal: null, todos: [], todoDone: 0, todoTotal: 0 }, ...over,
})

test('추론 및 승인 대기와 장시간 신호 없음, 중단 진행을 구분한다', () => {
  const view = fixture()
  const at = 2000 + QUIET_AFTER_MS
  expect(sessionStatus(view, at - 1)).toMatchObject({ quiet: false, label: '추론 중', canReconnect: false })
  expect(sessionStatus(view, at)).toMatchObject({ quiet: true, label: '새 신호 없음' })
  expect(sessionStatus({ ...view, state: 'requires_action' }, at)).toMatchObject({ quiet: false, label: '응답 대기', canReconnect: false })
  view.health!.connection = 'stopping'
  expect(sessionStatus(view, at).label).toBe('중단 중')
  view.health!.connection = 'lost'
  expect(sessionStatus({ ...view, state: 'error' }, at)).toMatchObject({ label: '연결 끊김', canReconnect: true })
})

test('안전하게 재연결할 수 있는 동안만 복구를 제안한다', () => {
  const view = fixture({ state: 'idle' })
  expect(sessionStatus(view, 12000).canReconnect).toBe(true)
  for (const v of [fixture({ state: 'idle', changingMode: true }), fixture({ state: 'idle', teamId: 'team' }),
    fixture({ state: 'idle', health: { connection: 'connected', canResume: false, lastSignalAt: 0 } }),
    fixture({ state: 'idle', health: { connection: 'recovering', lastSignalAt: 0 } })]) {
    expect(sessionStatus(v, 12000).canReconnect).toBe(false)
  }
  expect(renderToStaticMarkup(<ConnectionStatus view={view} cli="CLI" />)).toContain('세션 진단 · 연결됨')
})

test('하위 작업을 기다리는 상위 세션은 진단창과 복사본에서 같은 상태를 안내하고 재연결을 막는다', () => {
  const view = fixture({ state: 'idle' })
  const at = 100_000
  expect(sessionStatus(view, at, 'running')).toMatchObject({ label: '하위 작업 중', quiet: false, canReconnect: false })
  expect(sessionStatus(view, at, 'requires_action')).toMatchObject({ label: '하위 응답 대기', waiting: true, canReconnect: false })
  expect(healthReport(view, at, null, 'requires_action')).toContain('연결 · 연결됨\n상태 · 하위 응답 대기')
  expect(renderToStaticMarkup(<ConnectionStatus view={view} displayState="requires_action" cli="CLI" />)).toContain('세션 진단 · 하위 응답 대기')
  expect(sessionStatus({ ...view, tasks: [{ kind: 'task', description: '작업', id: '1', status: 'running' }] }, at))
    .toMatchObject({ label: '백그라운드 작업 중', canReconnect: false })
  expect(sessionStatus(view, at, 'idle')).toMatchObject({ label: '연결됨', canReconnect: true })
})

test('요청 시간, 최고 속도와 첫 답변 표시를 분리하고 복사본은 허용된 통계만 사용한다', () => {
  const view = fixture({ state: 'idle', health: { connection: 'connected', lastSignalAt: 4000, firstOutputAt: 1250, finishedAt: 4000, peakRate: 12.3 },
    turnUsage: { inputTokens: 100, outputTokens: 12, totalTokens: 112 } })
  const report = healthReport(view, 8000, { at: 8000, app: { cpu: 1.1, processes: 3, rssMiB: 123 } })
  expect(report).not.toMatch(/private|custom|token/)
  for (const value of ['첫 답변까지 · 250ms', '요청 시간 · 3.0초', '최고 속도 · 12.3 토큰/초', '요청 평균 · 4 토큰/초', 'CPU 1.1%', '출력 보고 · 12 토큰']) expect(report).toContain(value)
  expect(averageSpeed({ ...view, state: 'error' })).toBeNull()
  expect(averageSpeed({ ...view, turnUsageInterim: true })).toBeNull()
  expect(averageSpeed({ ...view, turnStartedAt: 3950 })).toBeNull()
  const noSample = healthRows(fixture(), 3200)
  expect(noSample).toContainEqual(['첫 답변까지', '첫 답변 대기'])
  expect(noSample).toContainEqual(['최고 속도', '—'])
})

test('도구 실행 및 잠시 멈춘 답변에서는 현재 속도와 구간 평균을 혼동하지 않는다', () => {
  const view = fixture({ turnLive: { source: 'codex', phase: 'answer', rate: 42, average: 31, outputTokens: 50, estimated: true } })
  expect(healthRows(view, 3000)).toContainEqual(['현재 속도', '42 토큰/초'])
  expect(healthRows(view, 65000)).not.toContainEqual(['현재 속도', '42 토큰/초'])
  expect(healthRows(view, 65000)).toContainEqual(['답변 구간 평균', '31 토큰/초'])
})
