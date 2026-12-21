import { expect, test } from 'vitest'
import { workerCacheOverflow } from './team-activity'
import type { SessionView } from './types'

function views(count: number) {
  const result: Record<string,SessionView> = {}
  for (let i = 0; i < count; i++) {
    const key = 'k'+i
    result[key] = { key,subagent:true,sessionId:'s'+i,workerEndedAt:i,state:'idle',pending:[] } as unknown as SessionView
  }
  return result
}

test('사용자가 보는 화면·탭·초안과 대기 작업을 빼고 최근 16개 이외의 담당자를 정리한다',() => {
  const list = views(26)
  list.k1.subagent = false
  list.k2.teamId = 'active'
  list.k3.outbox = { items:[] }
  list.k4.state = 'running'
  list.k5.state = 'requires_action'
  list.k6.pending = [{ kind:'permission',toolName:'Edit',input:{},id:'ask' }]
  list.k7.changingMode = true
  list.k8.sessionId = null
  expect(workerCacheOverflow(list,v => v.key === 'k0')).toEqual(['k9'])
  expect(workerCacheOverflow(views(16),() => false)).toHaveLength(0)
  expect(workerCacheOverflow(views(120),() => false)).toHaveLength(64)
})
