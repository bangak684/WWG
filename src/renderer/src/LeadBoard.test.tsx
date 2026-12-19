import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import type { Job, TeamBoard } from '../../shared/desk'
import type { SessionView } from '../../shared/types'
import { LeadBoard, LeadPlans, plansFor, PlanReply } from './LeadBoard'

const board: TeamBoard = { parallel: 2, tasks: [
  { id: 1, title: '검색 API', kind: 'heavy', task: '로직 수정', scope: ['api'], after: [] },
  { id: 2, title: '검색 화면', kind: 'front', task: '폼 연결', scope: ['ui'], after: [1] },
] }
const root = { id: 'A', group: 'A', key: 'lead', agent: 'codex', team: { stage: 'build', board, round: 0, limit: 1 }, status: 'running' } as Job
const job = { id: 'B', group: 'A', key: 'worker', step: { stage: 'build', taskId: 1 }, status: 'waiting', roleName: '헤비 워커', agent: 'claude', updates: [] } as unknown as Job

test('배정, 승인, 선행 작업 대기와 재시도 시 마지막 상태를 표시한다', () => {
  const render = (jobs: Job[]) => renderToStaticMarkup(<LeadBoard root={root} jobs={jobs} views={{ worker: {} as SessionView }} open={vi.fn()} rail />)
  const html = render([root, job])
  expect(html).toContain('승인·답변 필요')
  expect(html).toContain('선행 작업 대기')
  expect(html).toContain('검색 API')
  expect(html).toContain('헤비 워커 · claude')
  expect(html).toContain('프론트 워커 · ui · 선행 #1')
  const next = render([root, job, { ...job, step: { ...job.step!, fallback: true }, status: 'done', usedModel: '대체 모델' }])
  expect(next).toContain('대체 실행')
  expect(next).toContain('대체 모델')
  expect(next).not.toContain('승인·답변 필요')
  expect(next).not.toContain('선행 작업 대기')
  expect(next).toContain('1 / 2 구현')
})

test('현재 리드의 실제 계획 응답에만 작업별 목록을 보여 준다', () => {
  const jobs: Job[] = [root, { ...job, step: { stage: 'plan', round: 0 }, answer: '계획 원본' }]
  const render = (key: string) => renderToStaticMarkup(<LeadPlans.Provider value={plansFor(jobs, key, null)}>
    <PlanReply text="계획 원본">일반 답변</PlanReply>
  </LeadPlans.Provider>)
  expect(render('other')).toBe('일반 답변')
  expect(render('lead')).toContain('작업 2개')
  expect(render('lead')).toContain('폼 연결')
  expect(render('lead')).toContain('계획 원본')
})
