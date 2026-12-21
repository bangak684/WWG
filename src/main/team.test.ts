import { expect, test } from 'vitest'
import { runTeam, verdict, type StepRequest } from './team'

test('검토 응답의 마지막 한 줄에 있는 명시적 판정만 신뢰한다', () => {
  expect(verdict('검증 근거\nWWG_VERDICT: PASS\n')).toBe('pass')
  expect(verdict('근거\nWWG_VERDICT: FIX')).toBe('fix')
  for (const t of ['PASS', 'WWG_VERDICT: PASS\n아직 검사 중', 'WWG_VERDICT: PASS\nWWG_VERDICT: FIX',
    'WWG_VERDICT: BLOCKED', '알 수 없음', '', '예시 WWG_VERDICT: PASS', '문제 있음\nWWG_FIX: 1\nWWG_VERDICT: PASS']) expect(verdict(t)).toBe('blocked')
})

test('계획과 구현 뒤에 독립 검토와 QA를 함께 실행하고 같은 구현자에게 두 결과를 돌려보낸다', async () => {
  const log: StepRequest[] = []
  const result = await runTeam('기능 구현', 1, async (step) => {
    log.push(step)
    switch (step.stage) {
      case 'plan': return '작업 범위 정리'
      case 'check': return '계획 검토'
      case 'inspect': throw new Error('구현 흐름에서 조사 단계가 실행됨')
      case 'build': return '초기 변경'
      case 'fix': return '수정 완료'
      case 'review': return step.round ? '통과\nWWG_VERDICT: PASS' : '범위 검사 누락\nWWG_VERDICT: FIX'
      case 'test': return '테스트 7개 통과\nWWG_VERDICT: PASS'
      case 'report': return '요약'
    }
  })
  expect(log.map(s => s.stage)).toEqual(['plan','build','review','test','fix','review','test','report'])
  expect(log[1].instructions).toContain('작업 범위 정리')
  expect(log[2].instructions).toContain('초기 변경')
  expect(log[4].instructions).toContain('범위 검사 누락')
  expect(log[4].instructions).toContain('테스트 7개')
  expect(log[5].instructions).toContain('수정 완료')
  expect(log[7].instructions).toContain('수정 완료')
  expect(result).toEqual({ outcome: 'pass', answer: '요약' })
})

test('불명확한 판정은 멈추고 재검토 한도를 넘기지 않는다', async () => {
  for (const [answer, limit, count, outcome] of [
    ['검증이 불가', 2, 5, 'blocked'], ['문제\nWWG_VERDICT: FIX', 0, 5, 'fix'], ['문제\nWWG_VERDICT: FIX', 2, 11, 'fix'],
  ] as const) {
    let steps = 0
    const result = await runTeam('일', limit, async () => { steps++; return answer })
    expect(steps).toBe(count)
    expect(result.outcome).toBe(outcome)
  }
})

test('빠름 수준은 코드 검토와 재수정을 건너뛰고 테스트만 확인한다', async () => {
  const log: StepRequest[] = []
  const result = await runTeam('일', 2, async (step) => {
    log.push(step)
    if (step.stage === 'test') return '문제\nWWG_VERDICT: FIX'
    return '응답'
  }, 'quick')
  expect(log.map((s) => s.stage)).toEqual(['plan', 'build', 'test', 'report'])
  expect(result.outcome).toBe('fix')
})

test('정밀 수준은 구현 전에 계획을 검토하고 재수정 한도까지 반복한다', async () => {
  const log: StepRequest[] = []
  let round = 0
  const result = await runTeam('일', 1, async (step) => {
    log.push(step)
    if (step.stage === 'review') { round++; return round === 1 ? '문제\nWWG_VERDICT: FIX' : '통과\nWWG_VERDICT: PASS' }
    if (step.stage === 'test') return round === 1 ? '통과\nWWG_VERDICT: PASS' : '통과\nWWG_VERDICT: PASS'
    return '응답'
  }, 'thorough')
  expect(log.map((s) => s.stage)).toEqual(['plan', 'check', 'build', 'review', 'test', 'fix', 'review', 'test', 'report'])
  expect(log[1].instructions).toContain('계획을 검토')
  expect(log[2].instructions).toContain('계획 검토')
  expect(result.outcome).toBe('pass')
})

test('리드가 요구사항을 요약에서 빠뜨려도 두 검증자는 원래 목표와 판정 기준을 받는다',async () => {
  const goal = '메뉴에 새 기능을 넣고 한국어 키보드 이동은 그대로 두세요.'
  const checks:StepRequest[] = []
  const result = await runTeam(goal,1,async s => {
    if (s.stage === 'build') return '구현자의 추측'
    if (s.stage === 'review' || s.stage === 'test') {
      checks.push(s)
      return '근거\nWWG_VERDICT: PASS'
    }
    return '요약'
  },'standard',{ parallel:2,publish:() => {},planned:{ parallel:2,tasks:[
    { id:1,kind:'front',title:'메뉴',scope:['src/menu.ts'],task:'기능 추가',after:[] },
    { id:2,kind:'writer',title:'설명',scope:['README.md'],task:'문서화',after:[] },
  ] } })
  expect(result.outcome).toBe('pass')
  expect(checks).toHaveLength(2)
  for (const check of checks) {
    expect(check.instructions).toContain(goal)
    expect(check.instructions).not.toContain('구현자의 추측')
    expect(check.instructions).toContain('WWG_VERDICT: BLOCKED')
  }
})

test('리드가 조사만 선택해도 검토자는 원래 목표의 누락을 확인하고 수정 권한을 추가하지 않는다', async () => {
  const log: StepRequest[] = []
  const goal = '두 모듈에 정렬 기능을 구현하고 독립 검증해 줘.'
  const result = await runTeam(goal,2, async step => {
    log.push(step)
    if (step.stage === 'inspect') return '정렬 기능이 빠져 있음'
    if (step.stage === 'review') return '구현이 남았습니다.\nWWG_VERDICT: BLOCKED'
    return '조사만 완료했고 구현이 남았습니다.'
  },'standard',{ parallel:2,publish:()=>{},planned:{ parallel:2,inspect:true,tasks:[
    { id:1,kind:'worker',title:'목록',task:'정렬 확인',scope:['src'],after:[] },
  ] } })
  expect(log.map(step=>step.stage)).toEqual(['inspect','review','report'])
  expect(log[1].instructions).toContain(goal)
  expect(log[1].instructions).toContain('조사만으로는 충족되지 않습니다')
  expect(log[2].instructions).toContain('요청한 변경이 남아 있으면')
  expect(result.outcome).toBe('blocked')
})
