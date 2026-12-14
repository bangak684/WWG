import { expect, test, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Rail } from './Rail'
import { Home } from './Home'
import type { SessionMeta, SessionView } from '../../shared/types'
import { closedSections, compactChange, compactResult, railVisible, rowDetails, sessionList, filePage, FILE_PAGE, goalToggle, fileRange, revealFolder, addNotice, resultNotice, requestLabel, folderLimit, forkId, openId, activeSessions, initialState, progressLabel, reducer, rowsFor, showActivePanel, titleOf, type AppState } from './store'

vi.mock('./Settings', () => ({}))

const view = (over: Partial<SessionView> = {}): SessionView => ({
  key: 'k1', sessionId: null, agent: 'claude', dir: '/a', title: '제목', state: 'idle', entries: [], streamingText: '',
  summary: { goal: null, todos: [], todoDone: 0, todoTotal: 0 }, tasks: [], pending: [], git: null, provider: null, model: null, permissionMode: null, contextPercent: null, usage: null, allowRules: [],
  ...over,
})
const meta = (sessionId: string): SessionMeta => ({ sessionId, dir: '/a', title: `목록 ${sessionId}`, lastModified: 0, agent: 'claude' })
const withViews = (...views: SessionView[]): AppState => views.reduce((s, v) => reducer(reducer(s, { type: 'opened', view: v }), { type: 'select', key: v.key }), initialState)

test('오른쪽 칸은 켜 둔 상태에서 선택한 세션이나 실행 패널이 있을 때만 보인다', () => {
  const one = reducer(initialState, { type: 'opened', view: view({ state: 'running' }) })
  const two = reducer(one, { type: 'opened', view: view({ key: 'k2', state: 'requires_action' }) })
  expect(railVisible(initialState, true)).toBe(false)
  expect(railVisible(one, true)).toBe(false)
  expect(railVisible(two, true)).toBe(true)
  expect(railVisible(two, false)).toBe(false)
  expect(railVisible(withViews(view()), true)).toBe(true)
  expect(railVisible(withViews(view()), false)).toBe(false)
})

test('요약 묶음을 접거나 펼 때 다른 묶음은 유지하고 같은 상태는 중복하지 않는다', () => {
  const closed = closedSections(['goal'], 'info', false)
  expect(closed).toEqual(['goal', 'info'])
  expect(closedSections(closed, 'info', false)).toEqual(closed)
  expect(closedSections(closed, 'goal', true)).toEqual(['info'])
  expect(closedSections(closed, 'files', true)).toEqual(closed)
})

test('요약은 작업이 있을 때만 작업 묶음을 보이고 Diff 전환은 유지한다', () => {
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'wwg.railClosed' ? '["goal"]' : null })
  const render = (tasks: SessionView['tasks'], mode: 'summary' | 'diff' = 'summary') => renderToStaticMarkup(createElement(Rail, {
    view: view({ tasks }), mode, clis: [], hidden: [], onMode: () => {}, onResult: () => {},
    modelState: { models: [], status: null, failed: false, retry: () => {} },
  }))
  try {
    const html = render([])
    expect(html).not.toContain('하위 에이전트·작업')
    expect(render([{ id: '1', kind: '작업', description: '읽기', status: 'completed' }])).toContain('하위 에이전트·작업')
    expect(html).toContain('Diff')
    expect(render([], 'diff')).toContain('aria-label="변경 내용"')
    expect(html).toContain('<details><summary>목표</summary>')
    expect(html).toContain('<details open=""><summary>정보</summary>')
  } finally {
    vi.unstubAllGlobals()
  }
})

test('폴더 목록은 처음 읽는 중과 실패, 빈 목록을 구별하고 다시 읽을 수 있다', () => {
  expect(initialState.workspaceStatus).toBe('loading')
  const failed = reducer(initialState, { type: 'workspacesFailed' })
  expect(failed.workspaceStatus).toBe('error')
  expect(reducer(failed, { type: 'workspaces', dirs: [] }).workspaceStatus).toBe('ready')
  const ready = reducer(initialState, { type: 'workspaces', dirs: ['/a'] })
  expect(reducer(ready, { type: 'workspacesFailed' })).toBe(ready)
})

test('시작 화면은 위쪽에 끌기 띠를 두고 폴더가 없는 것을 확인한 뒤에만 추가를 안내한다', () => {
  const home = (state: AppState) => renderToStaticMarkup(createElement(Home, {
    state, notice: null, onOpen: () => {}, onSelect: () => {}, onAddWorkspace: () => {},
  }))
  expect(home(initialState)).not.toContain('폴더를 추가해 시작하세요')
  expect(home(initialState)).toContain('<main class="chat"><div class="drag">')
  expect(home(reducer(initialState, { type: 'workspacesFailed' }))).toContain('폴더 목록을 읽지 못했습니다')
  expect(home(reducer(initialState, { type: 'workspaces', dirs: [] }))).toContain('폴더를 추가해 시작하세요')
})

test('읽은 뒤 실제로 빈 폴더만 안내하고 새 세션이나 고정 세션이 있으면 숨긴다', () => {
  const empty = (state: AppState) => sessionList(state, ['s'], 'recent').folders[0].empty
  const loading = reducer(initialState, { type: 'workspaces', dirs: ['/a'] })
  expect(empty(loading)).toBe(false)
  const loaded = reducer(loading, { type: 'list', dir: '/a', sessions: [] })
  expect(empty(loaded)).toBe(true)
  expect(empty(reducer(loaded, { type: 'opened', view: view() }))).toBe(false)
  expect(empty(reducer(loaded, { type: 'list', dir: '/a', sessions: [meta('s')] }))).toBe(false)
})

test('자동 압축은 바꾼 조건만 반영하고 빈칸은 그 조건을 끈다', () => {
  const current = { maxTokens: 125000, idleMinutes: 60 }
  expect(compactChange(current, 'maxTokens', '200000')).toEqual({ maxTokens: 200000, idleMinutes: 60 })
  expect(compactChange(current, 'maxTokens', '')).toEqual({ maxTokens: null, idleMinutes: 60 })
  expect(compactChange(current, 'idleMinutes', '')).toEqual({ maxTokens: 125000, idleMinutes: null })
  for (const n of [1, 1440]) expect(compactChange(current, 'idleMinutes', String(n))).toEqual({ maxTokens: 125000, idleMinutes: n })
})

test('자동 압축은 Enter 뒤 초점 이탈로 반복된 값을 저장하지 않는다', () => {
  const current = { maxTokens: 100000, idleMinutes: 60 }
  expect(compactChange(current, 'idleMinutes', '60')).toBeNull()
  expect(compactChange(current, 'maxTokens', '100000')).toBeNull()
})

test('쉰 시간이 범위를 벗어나거나 숫자 입력에 실패하면 끄기로 저장하지 않고 안내한다', () => {
  const current = { maxTokens: 100000, idleMinutes: 60 }
  for (const text of ['0', '1441', '1.5', 'abc', null]) {
    expect(compactChange(current, 'idleMinutes', text)).toBe('쉰 시간은 1~1440 사이의 정수로 입력해 주세요.')
  }
})

test('자동 압축은 마지막 저장 결과를 알리고 실패하면 직전 저장값을 유지한다', () => {
  const settings = { maxTokens: 100000, idleMinutes: 60 }
  const first = { ...settings, idleMinutes: 30 }
  const pending = { ...first, maxTokens: null }
  const state = { settings, pending, saved: false, error: null }
  const earlier = compactResult(state, first, first)
  expect(earlier).toEqual({ ...state, settings: first })
  expect(compactResult(earlier, pending, '저장 실패')).toEqual({ settings: first, pending: null, saved: false, error: '저장 실패' })
  const done = compactResult(state, pending, pending)
  expect(done).toEqual({ settings: pending, pending: null, saved: true, error: null })
  expect(compactResult(done, first, '늦은 오류')).toBe(done)
  expect(compactResult(done, first, first)).toBe(done)
})

test('대화만 바뀌면 목록 계산 기준을 유지하고 행 정보가 바뀌면 갱신한다', () => {
  let s = withViews(view())
  const version = s.rowVersion
  s = reducer(s, { type: 'event', event: { type: 'delta', key: 'k1', text: '답' } })
  s = reducer(s, { type: 'event', event: { type: 'ops', key: 'k1', ops: [{ op: 'add', entry: { kind: 'assistant', id: 'a', text: '답' } }] } })
  s = reducer(s, { type: 'event', event: { type: 'patch', key: 'k1', patch: { streamingText: '', model: 'm', state: 'idle' } } })
  expect(s.rowVersion).toBe(version)
  for (const patch of [{ title: '변경' }, { agent: 'codex' }, { state: 'running' as const }, { sessionId: 's' },
    { pending: [{ id: 'q', kind: 'question' as const, questions: [] }] }, { worktree: { branch: 'b', path: '/b' } }, { workspace: '/b' }, { dir: '/c' }]) {
    const before = s.rowVersion
    s = reducer(s, { type: 'event', event: { type: 'patch', key: 'k1', patch } })
    expect(s.rowVersion).not.toBe(before)
  }
  expect(reducer(s, { type: 'event', event: { type: 'gone', key: 'k1' } }).rowVersion).not.toBe(s.rowVersion)
  expect(version).not.toBe(initialState.rowVersion)
})

test('폴더·고정·상태 묶음은 같은 행을 쓰고 같은 기록은 폴더별로 처음 연 세션을 따른다', () => {
  const s = withViews(view({ sessionId: 's', state: 'running' }), view({ sessionId: 's', key: 'k2' }),
    view({ key: 'k3', state: 'requires_action' }), view({ key: 'k4', dir: '/b', sessionId: 's' }))
  const state = { ...s, workspaces: ['/a', '/b'], lists: { '/a': [meta('s')], '/b': [meta('s')] } }
  const list = sessionList(state, [], 'recent')
  expect(list.working[0].row.key).toBe('k1')
  expect(list.folders[0].rows[1]).toBe(list.working[0].row)
  expect(list.folders[0].rows[0]).toBe(list.waiting[0].row)
  expect(list.folders[1].rows[0].key).toBe('k4')
  const pinned = sessionList(state, ['s'], 'recent')
  expect(pinned.pinned[0].row).toBe(pinned.working[0].row)
  expect(pinned.folders[0].rows.map((r) => r.key)).toEqual(['k3'])
})

test('묶음은 폴더와 CLI를 표시하고 일반 행은 필요한 부가 정보만 남긴다', () => {
  const row = rowsFor(withViews(view()), '/a')[0]
  expect(rowDetails(row, [])).toBe('')
  expect(rowDetails(row, [], '폴더')).toBe('폴더 · Claude Code')
  const other = { ...row, agent: 'oc', worktree: '긴 브랜치' }
  expect(rowDetails(other, [{ id: 'oc', name: 'OpenCode' }], '폴더')).toBe('폴더 · OpenCode · 워크트리')
  expect(rowDetails(other, [])).toBe('oc · 워크트리')
})

test('변경 파일은 50개씩 늘리고 전체 경로에서 대소문자 없이 찾는다', () => {
  const files = Array.from({ length: 127 }, (_, i) => ({ path: `src/${i + 1}.ts`, added: i, deleted: 0 }))
  expect(filePage(files, '', FILE_PAGE)).toMatchObject({ remaining: 77 })
  expect(filePage(files, '', FILE_PAGE).shown).toHaveLength(50)
  expect(filePage(files, '', 100).shown[50].path).toBe('src/51.ts')
  expect(filePage(files, '', 150).remaining).toBe(0)
  expect(filePage(files, ' SRC/127.TS ', 50).shown.map((f) => f.path)).toEqual(['src/127.ts'])
  expect(filePage(files, '없음', 50)).toEqual({ shown: [], remaining: 0 })
})

test('같은 파일명은 검색과 표시 범위 밖의 경로까지 구별하고 폴더의 끝 빗금을 지킨다', () => {
  const files = ['a/lib/index.ts', 'b/lib/index.ts', 'src/new/'].map((path) => ({ path, added: null, deleted: null }))
  expect(filePage(files, 'a/', 1).shown[0]).toMatchObject({ dir: 'a/lib/', name: 'index.ts', duplicate: true })
  expect(filePage(files, '', 1).shown[0].duplicate).toBe(true)
  expect(filePage(files, '', 3).shown[2]).toMatchObject({ dir: 'src/', name: 'new/', duplicate: false })
})

test('파일을 더 보면 검색어를 유지하고 검색어를 바꾸거나 지우면 처음 50개로 돌아간다', () => {
  const expanded = fileRange({ query: 'src', limit: 50 })
  expect(expanded).toEqual({ query: 'src', limit: 100 })
  expect(fileRange(expanded, 'lib')).toEqual({ query: 'lib', limit: 50 })
  expect(fileRange(expanded, '')).toEqual({ query: '', limit: 50 })
})

test('두 줄을 넘는 목표만 더 볼 수 있고 펼친 뒤에는 접을 수 있다', () => {
  expect(goalToggle(false, 40, 40)).toBeNull()
  expect(goalToggle(false, 60, 40)).toBe('더 보기')
  expect(goalToggle(true, 60, 60)).toBe('접기')
})

test('patch 이벤트는 얕게 합친다', () => {
  const before = withViews(view({ entries: [{ kind: 'user', id: 'u', text: '안녕' }] }))
  const after = reducer(before, { type: 'event', event: { type: 'patch', key: 'k1', patch: { state: 'running', model: 'm' } } })
  expect(after.views.k1.state).toBe('running')
  expect(after.views.k1.model).toBe('m')
  expect(after.views.k1.entries).toBe(before.views.k1.entries)
  expect(after.views.k1.title).toBe('제목')
})

test('ops 이벤트는 applyOps로 대화에 반영한다', () => {
  const after = reducer(withViews(view()), { type: 'event', event: { type: 'ops', key: 'k1', ops: [{ op: 'add', entry: { kind: 'assistant', id: 'a', text: '네' } }] } })
  expect(after.views.k1.entries).toHaveLength(1)
})

test('delta는 이어 붙고 streamingText 패치가 지운다', () => {
  let s = withViews(view())
  s = reducer(s, { type: 'event', event: { type: 'delta', key: 'k1', text: '안' } })
  s = reducer(s, { type: 'event', event: { type: 'delta', key: 'k1', text: '녕' } })
  expect(s.views.k1.streamingText).toBe('안녕')
  s = reducer(s, { type: 'event', event: { type: 'patch', key: 'k1', patch: { streamingText: '' } } })
  expect(s.views.k1.streamingText).toBe('')
})

test('모르는 키의 이벤트는 무시한다', () => {
  const before = withViews(view())
  expect(reducer(before, { type: 'event', event: { type: 'delta', key: '없음', text: 'x' } })).toBe(before)
  expect(reducer(before, { type: 'event', event: { type: 'patch', key: '없음', patch: { state: 'running' } } })).toBe(before)
})

test('opened는 화면 상태를 등록하고 마지막 열기 요청만 선택한다', () => {
  const before = reducer(withViews(view()), { type: 'opening', id: 'a' })
  const s = reducer(before, { type: 'opened', id: 'a', view: view({ key: 'k2' }) })
  expect(Object.keys(s.views)).toEqual(['k1', 'k2'])
  expect(s.selected).toBe('k2')
  expect(reducer(s, { type: 'select', key: 'k1' }).selected).toBe('k1')
})

test('rowsFor는 열린 새 세션을 위에, 목록 세션을 아래에 둔다', () => {
  let s = withViews(view({ key: 's1', sessionId: 's1', state: 'running' }), view({ key: 'new:1' }), view({ key: 'new:9', dir: '/다른-폴더' }))
  s = reducer(s, { type: 'list', dir: '/a', sessions: [meta('s1'), meta('s2')] })
  const rows = rowsFor(s, '/a')
  expect(rows.map((r) => r.key)).toEqual(['new:1', 's1', null])
  expect(rows.map((r) => r.state)).toEqual(['idle', 'running', 'idle'])
  expect(rows.map((r) => r.title)).toEqual(['제목', '목록 s1', '목록 s2'])
  // 새 세션에 sessionId가 생기고 목록에도 나타나면 한 줄만 나온다
  s = reducer(s, { type: 'event', event: { type: 'patch', key: 'new:1', patch: { sessionId: 's3' } } })
  expect(rowsFor(s, '/a').map((r) => r.key)).toEqual(['new:1', 's1', null])
  s = reducer(s, { type: 'list', dir: '/a', sessions: [meta('s3'), meta('s1'), meta('s2')] })
  expect(rowsFor(s, '/a').map((r) => [r.key, r.sessionId])).toEqual([['new:1', 's3'], ['s1', 's1'], [null, 's2']])
  expect(rowsFor(s, '/목록-없는-폴더')).toEqual([])
})

test('requires_action인 세션은 needsAnswer가 참이다', () => {
  const s = withViews(view({ key: 'k1', state: 'requires_action' }), view({ key: 'k2', state: 'running' }))
  expect(rowsFor(s, '/a').map((r) => [r.key, r.needsAnswer])).toEqual([['k2', false], ['k1', true]])
})

test('활성 세션이 둘 이상일 때만 실행 중인 세션 영역을 보인다', () => {
  expect(showActivePanel(activeSessions(withViews(view({ key: 'k1', state: 'running' }))))).toBe(false)
  const two = withViews(view({ key: 'k1', state: 'running' }), view({ key: 'k2', state: 'requires_action' }), view({ key: 'k3', state: 'idle' }), view({ key: 'k4', state: 'error' }))
  expect(showActivePanel(activeSessions(two))).toBe(true)
  expect(activeSessions(two).map((v) => v.key)).toEqual(['k1', 'k2'])
})

test('progressLabel', () => {
  expect(progressLabel(0, 0)).toBe('—')
  expect(progressLabel(3, 5)).toBe('3/5')
})

test('titleOf는 목록에 있는 세션이면 목록의 제목을 쓴다', () => {
  const listed = view({ key: 'new:1', sessionId: 's1', title: '처음 보낸 글' })
  const fresh = view({ key: 'new:2', title: '아직 목록에 없음' })
  const s = reducer(withViews(listed, fresh), { type: 'list', dir: '/a', sessions: [meta('s1')] })
  expect(titleOf(s, listed)).toBe('목록 s1')
  expect(titleOf(s, fresh)).toBe('아직 목록에 없음')
})

test('workspaces는 폴더 목록을 바꾼다', () => {
  expect(reducer(initialState, { type: 'workspaces', dirs: ['/a', '/b'] }).workspaces).toEqual(['/a', '/b'])
})

test('select 이벤트는 그 세션을 고르고, 모르는 세션이면 그대로 둔다', () => {
  const s = withViews(view({ key: 'k1' }), view({ key: 'k2' }))
  expect(s.selected).toBe('k2')
  expect(reducer(s, { type: 'event', event: { type: 'select', key: 'k1' } }).selected).toBe('k1')
  expect(reducer(s, { type: 'event', event: { type: 'select', key: 'nope' } })).toBe(s)
})

test('늦게 열린 세션은 직접 선택이나 알림 선택을 가로채지 않는다', () => {
  const before = reducer(withViews(view(), view({ key: 'k2' })), { type: 'opening', id: 'a' })
  for (const selected of [
    reducer(before, { type: 'select', key: 'k2' }),
    reducer(before, { type: 'event', event: { type: 'select', key: 'k1' } }),
  ]) {
    const s = reducer(selected, { type: 'opened', id: 'a', view: view({ key: 'late' }) })
    expect(s.selected).toBe(selected.selected)
    expect(s.views.late).toBeDefined()
    expect(s.opening).toEqual({})
  }
})

test('새 세션과 갈라내기가 엇갈려도 마지막 요청만 선택하고 예약은 끼어들지 않는다', () => {
  const id = openId('/a', null, 'acp')
  expect(id).not.toBe(openId('/b', null, 'acp'))
  expect(id).not.toBe(openId('/a', null, 'acp', { worktree: true }))
  expect(id).not.toBe(openId('/a', null))
  let s = reducer(withViews(view()), { type: 'opening', id })
  s = reducer(s, { type: 'opening', id: 'fork' })
  s = reducer(s, { type: 'event', event: { type: 'opened', view: view({ key: '예약' }) } })
  const first = { type: 'opened' as const, id, view: view({ key: 'acp' }) }
  const last = { type: 'opened' as const, id: 'fork', view: view({ key: '갈래' }) }
  expect(reducer(s, first).selected).toBe('k1')
  expect(reducer(reducer(s, first), last).selected).toBe('갈래')
  expect(reducer(reducer(s, last), first).selected).toBe('갈래')
  expect(reducer(reducer(s, { type: 'openFailed', id: 'fork', error: '실패' }), first).selected).toBe('k1')
})

test('여는 중인 행은 중복 요청을 막고 실패한 행만 오류를 보인 뒤 다시 시도한다', () => {
  const id = openId('/a', 's1')
  let s = reducer(initialState, { type: 'list', dir: '/a', sessions: [meta('s1'), meta('s2')] })
  s = reducer(s, { type: 'opening', id })
  expect(rowsFor(s, '/a').map((r) => r.opening)).toEqual([true, undefined])
  expect(reducer(s, { type: 'opening', id })).toBe(s)
  s = reducer(s, { type: 'openFailed', id, error: '읽기 실패' })
  expect(rowsFor(s, '/a').map((r) => r.opening)).toEqual(['읽기 실패', undefined])
  s = reducer(s, { type: 'opening', id })
  expect(rowsFor(s, '/a')[0].opening).toBe(true)
  s = reducer(s, { type: 'opened', id, view: view({ sessionId: 's1' }) })
  expect(s.opening).toEqual({})
  expect(s.selected).toBe('k1')
})

test('갈라내기 실패는 원래 세션의 해당 글에서만 다시 시도할 수 있다', () => {
  const id = forkId('k1', '글')
  let s = reducer(withViews(view()), { type: 'opening', id })
  s = reducer(s, { type: 'openFailed', id, error: '저장 전' })
  expect(s.opening[forkId('k1', '글')]).toBe('저장 전')
  expect(s.opening[forkId('k1', '다른 글')]).toBeUndefined()
  expect(s.opening[forkId('k2', '글')]).toBeUndefined()
  expect(reducer(s, { type: 'opening', id }).opening[id]).toBe(true)
})

test('공통 알림은 같은 종류를 한 건으로 묶고 다른 결과가 와도 오류를 남긴다', () => {
  const error = { kind: 'error' as const, text: '실패' }
  const success = { kind: 'success' as const, text: '완료' }
  const next = addNotice([error], success)
  expect(next).toEqual([success, error])
  expect(addNotice(next, { ...success, text: '새 결과' })).toEqual([{ ...success, text: '새 결과' }, error])
  expect(addNotice(next, null)).toBe(next)
})

test('작업 취소는 알리지 않고 바뀐 파일 없음과 성공을 구별한다', () => {
  expect(resultNotice(null)).toBeNull()
  expect(resultNotice('그 뒤로 바뀐 파일이 없습니다.')).toMatchObject({ kind: 'info' })
  expect(resultNotice('파일 1개를 되돌렸습니다.')).toEqual({ kind: 'success', text: '파일 1개를 되돌렸습니다.' })
})

test('승인·질문·여러 요청을 구별하고 요청 정보가 늦으면 응답 대기로 표시한다', () => {
  const a = { kind: 'permission' as const, id: 'a', toolName: 'Read', input: {} }
  const q = { kind: 'question' as const, id: 'q', questions: [] }
  const waiting = view({ state: 'requires_action' })
  expect(requestLabel(waiting)).toBe('응답 대기')
  expect(requestLabel(view())).toBeNull()
  expect(requestLabel({ ...waiting, pending: [a] })).toBe('승인')
  expect(requestLabel({ ...waiting, pending: [q] })).toBe('질문')
  expect(requestLabel({ ...waiting, pending: [a, q, { ...q, id: 'q2' }] })).toBe('응답 3건')
  const row = rowsFor(withViews(view({ state: 'running', pending: [q] })), '/a')[0]
  expect(row).toMatchObject({ needsAnswer: true, badge: '질문' })
})

test('읽지 않은 오류는 오류 배지와 새 결과 표시를 함께 남긴다', () => {
  const s = withViews(view({ state: 'running' }), view({ key: 'k2' }))
  const failed = reducer(s, { type: 'event', event: { type: 'patch', key: 'k1', patch: { state: 'error' } } })
  expect(rowsFor(failed, '/a')[1]).toMatchObject({ unread: true, badge: '오류', needsAnswer: false })
})

test('폴더는 선택하거나 여는 행까지 20개씩 늘리고 이미 펼친 범위를 줄이지 않는다', () => {
  const sessions = Array.from({ length: 61 }, (_, i) => meta(String(i + 1)))
  const s = reducer(withViews(view({ sessionId: '21' })), { type: 'list', dir: '/a', sessions })
  const rows = rowsFor(s, '/a')
  expect(folderLimit(rows, 20, null, null)).toBe(20)
  expect(folderLimit(rows, 20, s.selected, null)).toBe(40)
  expect(folderLimit(rows, 20, s.selected, openId('/a', '60'))).toBe(60)
  expect(folderLimit(rows, 60, s.selected, null)).toBe(60)
  expect(folderLimit(rows, 20, null, openId('/a', '20'))).toBe(20)
  expect(folderLimit(rows, 20, null, openId('/a', null))).toBe(20)
})

test('검색에서 고른 폴더만 열고 고정 세션이나 이미 열린 폴더는 그대로 둔다', () => {
  const closed = ['/a', '/b']
  const row = rowsFor(withViews(view({ sessionId: 's' })), '/a')[0]
  expect(revealFolder(closed, [], { dir: '/a', row })).toEqual(['/b'])
  expect(revealFolder(closed, ['s'], { dir: '/a', row })).toBe(closed)
  expect(revealFolder(closed, [], { dir: '/c', row })).toBe(closed)
})

test('정보에서 전체를 꺼도 현재 모델의 별칭과 자동 판단 권한은 남는다', ({ onTestFinished }) => {
  vi.stubGlobal('localStorage', { getItem: () => null })
  onTestFinished(() => { vi.unstubAllGlobals() })
  const models = [{ value: 'opus[1m]', displayName: 'Opus', supportsAutoMode: true }, { value: 'other', displayName: '다른 모델', supportsAutoMode: false }]
  const html = renderToStaticMarkup(createElement(Rail, {
    view: view({ model: 'opus' }), mode: 'summary', clis: [], onMode: () => {}, onResult: () => {},
    modelState: { models, status: null, failed: false, retry: () => {} }, hidden: ['opus[1m]', 'other'],
  }))
  expect(html).toContain('value="opus[1m]" selected="">Opus')
  expect(html).not.toContain('다른 모델')
  expect(html).toContain('자동 판단')
})
