import { expect, test } from 'vitest'
import { DESKTOP, type Job, type DeskSnapshot } from '../../shared/desk'
import { remoteKey, remoteMessage, remoteSessions } from './remoteSessions'
import { initialState, reducer, allRows, sessionList, visibleRows } from './store'

const job = { id: 'a', prompt: '첫 작업', agent: DESKTOP, status: 'done', source: 'app', created: 1, updated: 3, files: [], artifacts: [], updates: [], answer: '답', roleName: '설계' } as unknown as Job
const snapshot = (jobs: Job[]) => ({ jobs, desktop: { enabled: true } } as DeskSnapshot)

test('기존 ChatGPT 작업과 새 대화를 일반 목록, 검색, 대화에 표시하고 로컬 작업은 중복하지 않는다', () => {
  const r = remoteSessions(snapshot([{ ...job, thread: 'a', id: 'b', prompt: '계속', updated: 4 },
    job, { ...job, id: 'c', agent: DESKTOP, thread: 'd' }, { ...job, id: 'l', agent: 'codex' }]), { a: 4 })
  const state = { ...initialState, remoteRows: r.rows, views: r.views }
  expect(allRows(state)).toHaveLength(2)
  expect(visibleRows(sessionList(state, [], 'recent'), [])).toHaveLength(2)
  expect(r.views['chat:a'].title).toBe('설계 · 첫 작업')
  expect(r.views['chat:a'].entries.map((e) => e.kind)).toEqual(['user', 'assistant', 'user', 'assistant'])
  expect(Object.keys(r.unread)).toEqual(['chat:d'])
  expect(remoteMessage(r.info['chat:a'], ' 다음 ', [])).toMatchObject({type:'chat', thread: 'a', text:'다음'})
  const offline = remoteSessions({ ...snapshot([job]), desktop: { ...snapshot([]).desktop, enabled: false } }, {})
  expect(() => remoteMessage(offline.info['chat:a'], '다음', [])).toThrow('연결')
})

test('진행 중인 작업은 추가 지시로, 질문은 답변으로 전달한다', () => {
  for (const status of ['queued','running','waiting'] as const) {
    const r = remoteSessions(snapshot([{ ...job, status }]), {})
    expect(remoteMessage(r.info['chat:a'], '본문', [])).toEqual({ type:status === 'waiting' ? 'answer' : 'extra', id:'a', text:'본문' })
    expect(() => remoteMessage(r.info['chat:a'], '본문', ['f'])).toThrow()
  }
})

test('첫 응답이 늦게 도착해도 다른 세션으로 이동한 사용자를 되돌리지 않는다', () => {
  const from = remoteKey(DESKTOP)
  const action = { type: 'sentChat', from, key: 'chat:a' } as const
  expect(reducer({ ...initialState, selected: from }, action).selected).toBe('chat:a')
  expect(reducer({ ...initialState, selected: 'local' }, action).selected).toBe('local')
})

test('GPT 이미지는 일반 대화에 묶되 ChatGPT 앱 연결과 전송 경로를 공유하지 않는다', () => {
  const image = { ...job, id: 'picture', thread: 'image', agent: '@image', roleName: undefined }
  const r = remoteSessions(snapshot([{ ...image, id: 'edit', status: 'running' }, image]), {})
  expect(r.info['new:chat:@image'].connected).toBe(false)
  expect(r.info['chat:image'].turns).toHaveLength(2)
  expect(r.views['chat:image'].state).toBe('running')
  expect(r.views['chat:image'].agent).toBe('@image')
  expect(() => remoteMessage(r.info['chat:image'], '수정', [])).toThrow('이미지 요청')
  expect(r.rows).toHaveLength(1)
})

test('GPT 이미지의 사용량은 현재 요청에서 보고된 경우에만 해당 대화에 표시한다', () => {
  const image = { ...job, id: 'i1', thread: 'image', agent: '@image' }
  const imageUsage = { turn: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
    context: { contextPercent: 1, contextTokens: { used: 1000, limit: 100000 } } }
  const r = remoteSessions(snapshot([{ ...image, imageUsage }]), {})
  expect(r.views['chat:image'].turnUsage?.totalTokens).toBe(120)
  expect(r.views['chat:image'].contextTokens?.used).toBe(1000)
  const next = remoteSessions(snapshot([{ ...image, id: 'i2', status: 'running' }, { ...image, imageUsage }]), {})
  expect(next.views['chat:image'].turnUsage).toBeUndefined()
  expect(next.views['chat:image'].contextTokens).toBeUndefined()
})

test('폐기한 수신처와 옛 질문은 대화, 미확인 표시, 새 세션에 나타나지 않는다', () => {
  const r = remoteSessions(snapshot([{ ...job, agent: '@dot', status: 'waiting' }]), {})
  expect(r.rows).toEqual([])
  expect(r.unread).toEqual({})
  expect(Object.keys(r.info).sort()).toEqual(['new:chat:@desktop', 'new:chat:@image'])
})
