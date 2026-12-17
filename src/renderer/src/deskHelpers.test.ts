import { expect, test } from 'vitest'
import { batchDraft, readBatch, teamDrafts, jobFilter, batchSummary } from './deskHelpers'
import type { Job } from '../../shared/desk'

const roles = ['설계','구현','검토'].map((name, i) => ({ id: 'role-' + i, name, agent: 'codex', model: 'm', instructions: '지침 ' + name, effort: 'high' }))
const team = { name: '개발', ids: roles.map((r) => r.id) }

test('역할 조합은 순서와 설정을 보존하고 사용할 수 없는 CLI를 임의 대체하지 않는다', () => {
  const rows = teamDrafts(team, roles, ['codex'], '공통 지시', true)
  expect(rows.map((r) => r.role)).toEqual(team.ids)
  expect(rows.every((r) => r.prompt === '공통 지시' && r.effort === 'high' && r.worktree)).toBe(true)
  expect(() => teamDrafts(team, roles, ['opencode'], '', false)).toThrow()
  expect(() => teamDrafts(team, roles.slice(1), ['codex'], '', false)).toThrow()
})

test('병렬 초안은 프로젝트를 지키고 만료될 첨부 토큰은 남기지 않는다', () => {
  const rows = teamDrafts(team, roles, ['codex'], '공통 지시', false)
  rows[0].files = [{ name: '비공개.zip', id: 'secret-token', size: 34 }]
  const text = batchDraft(rows, '/project')
  expect(text).not.toContain('secret-token')
  expect(text).not.toContain('비공개.zip')
  const saved = readBatch(text)
  expect(saved?.project).toBe('/project')
  expect(saved?.hadFiles).toBe(true)
  expect(saved?.rows[0].files).toEqual([])
  expect(readBatch('{bad}')).toBeUndefined()
})

test('실패 필터와 한글 검색, 묶음별 결과 복사는 경로와 파일 내용을 제외한다', () => {
  const j = { agent: 'codex', dir: '/private/tmp/demo', prompt: '검토', answer: '검증 완료', updates: [], status: 'failed', artifacts: [{ name: '보고서.pdf' }] } as unknown as Job
  expect(jobFilter(j, 'failed', '검증 보고서'.normalize('NFD'))).toBe(true)
  expect(jobFilter(j, 'active', '검토')).toBe(false)
  expect(batchSummary([j])).toContain('보고서.pdf')
  expect(batchSummary([j])).not.toContain(j.dir)
})

test('빠른 명령에서 한글 자모와 여러 검색어를 지원한다', async () => {
  const { quickActions } = await import('./quickActions')
  expect(quickActions('세션 초안'.normalize('NFD'))[0][0]).toBe('inbox')
  expect(quickActions('400K')[0][0]).toBe('compact')
  expect(quickActions('역할 편집')[0][0]).toBe('subagents')
  expect(quickActions('역할')[0][0]).toBe('subagents')
  expect(quickActions('역할 조합')[0][0]).toBe('desk')
  expect(quickActions('없는 이름')).toHaveLength(0)
})

test('대화 복사는 과거부터 정렬하고 질문과 답변을 포함하며 처리 중인 메시지에 새 답변을 표시하지 않는다', async () => {
  const { chatTranscript, chatUnread } = await import('./deskHelpers')
  const old = { prompt: '처음', agent: '@desktop', updates: [{ kind: 'question', text: '확인?' }, { kind: 'answer', text: '네' }], answer: '이전 답변', artifacts: [] } as unknown as Job
  const now = { ...old, updated: 4, status: 'done' as const, prompt: '두 번째', updates: [], answer: '새 답변' }
  const result = chatTranscript([now, old])
  expect(result.indexOf('확인?')).toBeLessThan(result.indexOf('이전 답변'))
  expect(result.indexOf('이전 답변')).toBeLessThan(result.indexOf('두 번째'))
  expect(chatUnread(now, 3)).toBe(true)
  expect(chatUnread(now, 4)).toBe(false)
  expect(chatUnread({ ...now, status: 'waiting' }, 1)).toBe(false)
})

test('이전 수신처의 작업 초안은 글만 살리고 에이전트를 새로 고르도록 한다', async () => {
  const rows = teamDrafts(team, roles, ['codex'], '유지할 지시', true)
  const original = { ...rows[0], agent: '@dot', environment: 'web' }
  const batch = readBatch(batchDraft([original, rows[1]], '/project'))
  expect(batch?.rows[0]).toMatchObject({ prompt: original.prompt, agent: '', effort: '', model: '', worktree: false, environment: '' })
  expect(batch?.rows[0].role).toBeUndefined()
  expect(batch?.rows[1]).toEqual(rows[1])
  const { quickActions } = await import('./quickActions')
  for (const q of ['Dot', '터널']) expect(quickActions(q)).toEqual([])
  expect(quickActions('ChatGPT 앱 새 세션')[0][0]).toBe('appChat')
})
