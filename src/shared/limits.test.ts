import { expect, test } from 'vitest'
import { agyLimits, claudeLimits, codexLimits, inTime, museLimits, UNREADABLE } from './limits'

test('Claude: 5시간, 주간, 모델별 주간 한도의 남은 퍼센트를 낸다', () => {
  const raw = {
    subscription_type: 'max',
    rate_limits_available: true,
    rate_limits: {
      five_hour: { utilization: 19, utilization_precise: 18.7, resets_at: '2026-12-14T14:39:59.772079+00:00' },
      seven_day: { utilization: 44, resets_at: '2026-12-17T20:59:59.772097+00:00' },
      seven_day_opus: null,
      limits: [
        { kind: 'session', group: 'session', percent: 19, resets_at: '2026-12-14T14:39:59.772079+00:00', scope: null },
        { kind: 'weekly_scoped', group: 'weekly', percent: 61, resets_at: '2026-12-17T20:59:59.772257+00:00', scope: { model: { id: null, display_name: 'Fable' }, surface: null } },
      ],
    },
  }
  expect(claudeLimits(raw)).toEqual({
    plan: 'max',
    note: null,
    windows: [
      { label: '5시간', leftPercent: 81, resetsAt: Date.parse('2026-12-14T14:39:59.772079+00:00') },
      { label: '주간', leftPercent: 56, resetsAt: Date.parse('2026-12-17T20:59:59.772097+00:00') },
      { label: '주간 · Fable', leftPercent: 39, resetsAt: Date.parse('2026-12-17T20:59:59.772257+00:00') },
    ],
  })
})

test('Claude: 구독이 아닌 로그인이면 한도가 없다고 알린다', () => {
  expect(claudeLimits({ subscription_type: null, rate_limits_available: false, rate_limits: null })).toEqual({ plan: null, windows: [], note: '구독 한도가 적용되지 않는 로그인입니다(API 키 등).' })
  expect(claudeLimits('x')).toEqual({ plan: null, windows: [], note: UNREADABLE })
})

test('Codex: 창 길이로 이름을 붙이고 쓴 퍼센트를 남은 퍼센트로 바꾼다', () => {
  const raw = { rateLimits: { limitId: 'codex', primary: { usedPercent: 95, windowDurationMins: 43200, resetsAt: 1798189981 }, secondary: { usedPercent: 10, windowDurationMins: 300, resetsAt: null }, planType: 'free' } }
  expect(codexLimits(raw)).toEqual({ plan: 'free', note: null, windows: [{ label: '30일', leftPercent: 5, resetsAt: 1798189981000 }, { label: '5시간', leftPercent: 90, resetsAt: null }] })
  expect(codexLimits({ rateLimits: { primary: null, secondary: null, planType: null } })).toEqual({ plan: null, windows: [], note: '한도 정보가 없습니다.' })
  expect(codexLimits({})).toEqual({ plan: null, windows: [], note: UNREADABLE })
})

test('Antigravity: 모델 묶음마다 주간과 5시간 한도를 낸다', () => {
  const raw = { status: 'SUCCESS', command: { name: 'usage', data: { groups: [
    { name: 'Gemini Models', buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.9418995976448059, reset_time: '2026-12-16T04:20:07Z' }, { id: 'gemini-5h', window: '5h', remaining_fraction: 1, reset_time: '2026-12-14T14:53:26Z' }] },
    { name: 'Claude and GPT models', buckets: [{ id: '3p-weekly', window: 'weekly', remaining_fraction: 1 }] },
  ] } } }
  expect(agyLimits(raw)).toEqual({ plan: null, note: null, windows: [
    { label: 'Gemini Models · 주간', leftPercent: 94, resetsAt: Date.parse('2026-12-16T04:20:07Z') },
    { label: 'Gemini Models · 5시간', leftPercent: 100, resetsAt: Date.parse('2026-12-14T14:53:26Z') },
    { label: 'Claude and GPT models · 주간', leftPercent: 100, resetsAt: null },
  ] })
  expect(agyLimits({ status: 'ERROR' })).toEqual({ plan: null, windows: [], note: UNREADABLE })
})

test('Muse: 구독 한도가 없으면 그렇게 알린다', () => {
  expect(museLimits({ allowance: null, hint: null, reason: 'no_allowance', schemaVersion: 1 })).toEqual({ plan: null, windows: [], note: '구독 한도가 없습니다.' })
  expect(museLimits(null)).toEqual({ plan: null, windows: [], note: UNREADABLE })
})

test('오류·손상 응답을 구독이나 계정 상태로 해석하지 않는다', () => {
  for (const raw of [{}, [], { rate_limits_available:true, rate_limits:null }, { rate_limits_available:true, rate_limits:[] },
    { rate_limits_available:'false' }, { error:'failure', rate_limits_available:false }]) {
    expect(claudeLimits(raw).note).toBe(UNREADABLE)
  }
  expect(codexLimits({ rateLimits:[] }).note).toBe(UNREADABLE)
  expect(codexLimits({ rateLimitsByLimitId:[] }).note).toBe(UNREADABLE)
  expect(museLimits({ error:'authentication service', allowance:null }).note).toBe(UNREADABLE)
  expect(agyLimits({ status:'ERROR', command:{ data:{ groups:[] } } }).note).toBe(UNREADABLE)
})

test('남은 한도에 유효하지 않은 숫자나 날짜를 표시하지 않고 같은 Codex 묶음은 한 번만 센다', () => {
  const main = { limitId:'other', primary:{ usedPercent:40, windowDurationMins:-1, resetsAt:Infinity } }
  expect(codexLimits({ rateLimitsByLimitId:{ codex:main } }).windows).toEqual([{ label:'한도', leftPercent:60, resetsAt:null }])
  for (const bad of [Infinity, -Infinity, NaN]) {
    expect(claudeLimits({ rate_limits_available:true, rate_limits:{ five_hour:{ utilization:bad } } }).windows).toEqual([])
    expect(agyLimits({ command:{ data:{ groups:[{ buckets:[{ remaining_fraction:bad }] }] } } }).windows).toEqual([])
  }
})

test('퍼센트는 0과 100 사이로 맞춘다', () => {
  expect(codexLimits({ rateLimits: { primary: { usedPercent: 130, windowDurationMins: 10080 }, secondary: null } }).windows).toEqual([{ label: '주간', leftPercent: 0, resetsAt: null }])
})

test('다시 차는 때를 짧게 적는다', () => {
  const now = 1_000_000_000_000
  expect(inTime(now + 30 * 60_000, now)).toBe('30분 뒤')
  expect(inTime(now + 5 * 3_600_000, now)).toBe('5시간 뒤')
  expect(inTime(now + 3 * 86_400_000, now)).toBe('3일 뒤')
  expect(inTime(now - 1000, now)).toBe('곧')
})
