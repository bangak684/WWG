import { expect, test } from 'vitest'
import type { Role, TeamBoard } from '../shared/desk'
import { DEFAULT_TEAM, leadRequest, restoredTeams, validRoute, type TeamSettings } from '../shared/team-settings'
import { chatTeams } from './team-settings'

const lead = { key:'lead', agent:'codex', model:'main', effort:'medium' }
const role: Role = { id:'route-heavy', name:'이벤트 담당', instructions:'사례를 수집하고\n누락 조건을 검증하세요.', agent:'claude', model:'sonnet', effort:'high' }

test('저장된 역할 한 개가 잘못돼도 나머지 역할과 일반 메시지 전송은 유지한다', () => {
  const raw = {
    parallel:8, limit:-1, advisor:'true', backup:true,
    overrides:{ heavy:{ ...role, unknown:'discard' }, front:{ ...role, name:' ' }, writer:3, extra:role },
  } as unknown as TeamSettings
  const restored = restoredTeams(raw)
  expect(chatTeams.safeParse(raw).success).toBe(false)
  expect(restored).toEqual({ ...DEFAULT_TEAM, backup:true, overrides:{ heavy:role } })
  expect(chatTeams.parse(restored)).toEqual(restored)
  expect(restoredTeams({ ...raw,overrides:null } as unknown as TeamSettings).overrides).toEqual({})
})

test('공백 이름, 줄바꿈이 있는 모델과 너무 긴 입력을 일반 메시지에 섞지 않는다', () => {
  expect(validRoute(role)).toBe(true)
  for (const field of [
    { name:' ' }, { name:'a'.repeat(49) }, { agent:'' }, { agent:'a\0b' }, { id:'other/role' },
    { instructions:'\n\t' }, { instructions:'a'.repeat(4001) }, { model:'a\nb' }, { effort:'a'.repeat(33) },
  ]) {
    const overrides = { heavy:{ ...role,...field } }
    expect(validRoute(overrides.heavy)).toBe(false)
    expect(restoredTeams({ ...DEFAULT_TEAM,overrides })).toEqual(DEFAULT_TEAM)
  }
})

test('배정한 역할에만 지정한 CLI가 적용되고 사용하지 않는 설정은 다음 요청에 남는다', () => {
  const settings = restoredTeams({ ...DEFAULT_TEAM,overrides:{ heavy:role,test:role,advisor:role,fallback:role } })
  const board: TeamBoard = { parallel:2, inspect:true, tasks:[{ id:1, task:'분석', title:'이벤트', scope:['src'], kind:'heavy', after:[] }] }
  const plan = leadRequest(lead, '함께 조사해 줘', settings, board)
  expect(plan.routing?.heavy).toEqual(role)
  expect(plan.roles?.test.agent).toBe(lead.agent)
  expect(plan.roles?.build.model).toBe(lead.model)
  expect(plan.routing?.advisor).toBeUndefined()
  expect(plan.routing?.fallback).toBeUndefined()
  const build = leadRequest(lead, '구현해 줘', { ...settings, advisor:true,backup:true }, { ...board,inspect:false })
  expect(build.roles?.test.agent).toBe(role.agent)
  expect(build.routing?.advisor?.instructions).toBe(role.instructions)
  expect(build.routing?.fallback).toEqual({ agent:role.agent, model:role.model, effort:role.effort })
})
