import { sessionRoles, sessionDisplay, allRows as deskRows } from './store'
import { expect, test, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Rail } from './Rail'
import { Chat, moveDraft, seedDraft } from './Chat'
import { CliPicker } from './CliPicker'
import { Home } from './Home'
import type { SessionMeta, SessionView } from '../../shared/types'
import { closedSections, compactChange, compactResult, railVisible, rowDetails, sessionList, withoutTeamDuplicates, foldChildHistory, visibleRows, filePage, FILE_PAGE, goalToggle, fileRange, revealFolder, addNotice, resultNotice, requestLabel, folderLimit, forkId, openId, activeSessions, initialState, progressLabel, reducer, rowsFor, showActivePanel, titleOf, type AppState } from './store'

vi.mock('./Settings', () => ({}))

const view = (over: Partial<SessionView> = {}): SessionView => ({
  key: 'k1', sessionId: null, agent: 'claude', dir: '/a', title: '제목', state: 'idle', entries: [], streamingText: '',
  summary: { goal: null, todos: [], todoDone: 0, todoTotal: 0 }, tasks: [], pending: [], git: null, provider: null, model: null, effort: null, effortChoices: [], permissionMode: null, contextPercent: null, usage: null, allowRules: [],
  ...over,
})
const meta = (sessionId: string): SessionMeta => ({ sessionId, dir: '/a', title: `목록 ${sessionId}`, lastModified: 0, agent: 'claude' })
const withViews = (...views: SessionView[]): AppState => views.reduce((s, v) => reducer(reducer(s, { type: 'opened', view: v }), { type: 'select', key: v.key }), initialState)

test('선택 창은 두 목록과 현재 항목을 알리고 대화가 있을 때만 새 세션을 예고한다', () => {
  const clis = [
    { label: 'Claude Code', value: 'claude:login', agent: 'claude', provider: 'login' },
    { label: 'Codex', value: 'codex', agent: 'codex', provider: null },
  ]
  const render = (key: string) => renderToStaticMarkup(createElement(CliPicker, {
    view: view({ key, model: 'opus' }), clis, settings: { hidden: {} },
    models: [{ value: 'opus[1m]', displayName: 'Opus', supportsAutoMode: true }], onPick: async () => {}, onClose: () => {},
  }))
  const html = render('saved')
  expect(html).toContain('role="combobox"')
  expect(html).toContain('role="listbox" aria-label="사용 CLI"')
  expect(html).toContain('role="listbox" aria-label="모델"')
  expect(html.match(/aria-current="true"/g)).toHaveLength(2)
  expect(html).toContain('기본 모델')
  expect(html.match(/새 세션으로 열림/g)).toHaveLength(1)
  expect(render('new:1')).not.toContain('새 세션으로 열림')
})

test('선택 창과 정보는 지원할 때만 같은 추론 강도와 기본 항목을 보인다', ({ onTestFinished }) => {
  vi.stubGlobal('localStorage', { getItem: () => null })
  onTestFinished(() => { vi.unstubAllGlobals() })
  const clis = [{ label: 'Codex', value: 'codex', agent: 'codex', provider: null }]
  const render = (v: SessionView) => [
    renderToStaticMarkup(createElement(CliPicker, { view: v, clis, settings: { hidden: {} }, models: [], onPick: async () => {}, onClose: () => {} })),
    renderToStaticMarkup(createElement(Rail, { view: v, mode: 'summary', clis, hidden: [], onMode: () => {}, onResult: () => {},
      modelState: { models: [], status: null, failed: false, retry: () => {} } })),
  ]
  for (const html of render(view({ agent: 'codex' }))) expect(html).not.toContain('추론 강도')
  const effortChoices = [{ value: 'xhigh', displayName: 'Extra High' }, { value: 'deep', displayName: 'Deep' }]
  for (const html of render(view({ agent: 'codex', effortChoices, effort: 'xhigh' }))) {
    expect(html).toContain('추론 강도')
    expect(html).toContain('<option value="">기본</option><option value="xhigh" selected="">매우 높음</option><option value="deep">Deep</option>')
  }
})

test.each([
  ['deepseek', 'DeepSeek V4.1 Flash Abliterated', ['off', 'low', 'high', 'max']],
  ['opencode', 'Qwen4 35B A3B Abliterated', ['none', 'high', 'max', 'default']],
] as const)('%s의 Abliterated 모델에서 입력창에 추론 강도와 끄기 항목을 표시한다', (agent, model, levels) => {
  const effortChoices = levels.map(value => ({ value, displayName: value }))
  const html = renderToStaticMarkup(createElement(Chat, {
    view: view({ agent, model, effort: 'high', effortChoices }), cli: agent, model, title: '대화', notice: null,
    picker: { clis: [], settings: { hidden: {} }, models: [], onPick: async () => {} },
    opening: {}, findAt: 0, list: true, rail: true, onCloseFind: vi.fn(), onToggleList: vi.fn(), onToggleRail: vi.fn(), onRewind: vi.fn(), onFork: vi.fn(),
  }))
  expect(html).toContain('aria-label="추론 강도"')
  expect(html).toContain(`<option value="${levels[0]}">끄기</option>`)
  expect(html).toContain('<option value="high" selected="">높음</option>')
  expect(html).toContain('<option value="max">최대</option>')
})

test('새 세션으로 초안 글을 옮기고 실행 중과 응답 대기 중에는 입력창 선택 단추를 잠근다', () => {
  const render = (key: string, state: SessionView['state'] = 'idle') => renderToStaticMarkup(createElement(Chat, {
    view: view({ key, state, agent: 'codex' }), cli: 'Codex', model: '기본 모델', title: '대화', notice: null,
    picker: { clis: [], settings: { hidden: {} }, models: [], onPick: async () => {} },
    opening: {}, findAt: 0, list: true, rail: true, onCloseFind: vi.fn(), onToggleList: vi.fn(), onToggleRail: vi.fn(), onRewind: vi.fn(), onFork: vi.fn(),
  }))
  seedDraft('source', '초안 한 줄\n다음 줄')
  moveDraft('source', 'new:next')
  expect(render('source')).not.toContain('초안 한 줄')
  expect(render('new:next')).toContain('초안 한 줄\n다음 줄')
  expect(render('new:next')).toContain('title="Codex · 기본 모델"')
  for (const state of ['running', 'requires_action'] as const) {
    expect(render('source', state)).toMatch(/class="button composer-cli"[^>]*disabled=""[^>]*title="Codex · 기본 모델 · 실행이 끝난 뒤에 바꿀 수 있습니다"/)
  }
})

test('승인 대기와 작업 중에 입력창과 정보 패널에서 권한을 바꾸고 현재·다음 권한을 구분한다', ({ onTestFinished }) => {
  vi.stubGlobal('localStorage', { getItem: () => null })
  onTestFinished(() => { vi.unstubAllGlobals() })
  const render = (patch: Partial<SessionView>) => {
    const v = view({
      agent: 'codex', state: 'running', permissionMode: 'default', turnPermissionMode: 'fullAccess',
      permissionChoices: ['readOnly', 'default', 'autoApprove', 'fullAccess'],
      tasks: [{ id: 't1', status: 'running', kind: 'task', description: '빌드' }],
      outbox: { items: [{ id: 'q1', preview: '추가', images: 0, effort: null }] },
      ...patch,
    })
    return [
      renderToStaticMarkup(createElement(Chat, {
        view: v, cli: 'Codex', model: '기본 모델', title: '대화', notice: null,
        picker: { clis: [], settings: { hidden: {} }, models: [], onPick: async () => {} },
        opening: {}, findAt: 0, list: true, rail: true, onCloseFind: vi.fn(), onToggleList: vi.fn(), onToggleRail: vi.fn(), onRewind: vi.fn(), onFork: vi.fn(),
      })),
      renderToStaticMarkup(createElement(Rail, { view: v, mode: 'summary', clis: [], hidden: [], onMode: vi.fn(), onResult: vi.fn(),
        modelState: { models: [], status: null, failed: false, retry: vi.fn() } })),
    ]
  }
  const locked = /<select[^>]*aria-label="대화 권한"[^>]*disabled/
  for (const html of render({})) {
    expect(html).toMatch(/<select[^>]*aria-label="대화 권한"[^>]*data-high="true"/)
    expect(html).not.toMatch(locked)
    expect(html).toContain('현재 작업은 풀 액세스 · 작업 종료 후 작업 공간')
  }
  const waiting = render({ state: 'requires_action', pending: [{ id: '1', kind: 'permission', toolName: 'Edit', input: {} }] })
  for (const html of waiting) {
    expect(html).not.toMatch(locked)
    expect(html).toContain('직접 응답')
  }
  for (const patch of [{ teamId: 'team' }, { changingMode: true }, { outbox: { items: [], delivering: 'q1' } }]) {
    for (const html of render(patch)) expect(html).toMatch(locked)
  }
})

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
    const sections = Array.from(html.matchAll(/<details([^>]*)><summary>(.*?)<\/summary>/g), ([, attrs, body]) => ({
      label: body.replace(/<[^>]+>/g, ''), open: /\bopen\b/.test(attrs),
    }))
    expect(sections).toContainEqual({ label: '목표', open: false })
    expect(sections).toContainEqual({ label: '정보', open: true })
  } finally {
    vi.unstubAllGlobals()
  }
})

test('요약 수치로 이동할 수 있고 현재 할 일은 목록을 접을 때만 상단에 나타난다', () => {
  const render = () => renderToStaticMarkup(createElement(Rail, {
    view: view({
      contextPercent: 87,
      summary: { goal: null, todos: [{ content: '검증', activeForm: '변경 확인 중', status: 'in_progress' }], todoDone: 0, todoTotal: 1 },
      git: { isRepo: true, branch: 'main', changes: [
        { path: 'a', added: 4, deleted: 2 }, { path: 'b', added: 2, deleted: 3 }, { path: 'c', added: null, deleted: null },
      ] },
    }),
    mode: 'summary', clis: [], hidden: [], onMode: () => {}, onResult: () => {},
    modelState: { models: [], status: null, failed: false, retry: () => {} },
  }))
  const html = render()
  const overview = html.split('<details')[0].replace(/<[^>]+>/g, '')
  for (const text of ['main', '+6', '−5', '87%']) expect(overview).toContain(text)
  expect(overview).not.toContain('변경 확인 중')
  expect(html).toContain('aria-current="step"')
  expect(html.match(/<button [^>]*class="rail-metric/g)).toHaveLength(3)
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'wwg.railClosed' ? '["todos"]' : null })
  try {
    expect(render().split('<details')[0]).toContain('변경 확인 중')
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
  for (const patch of [{ title: '변경' }, { agent: 'codex' }, { state: 'running' as const }, { sessionId: 's' }, { subagent: true },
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

test('Claude 세션 기록에서 현재 모델의 별칭은 남기고 지원하는 권한 모드를 보여 준다', ({ onTestFinished }) => {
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

test('메인만 보기는 열려 있거나 고정된 하위 세션까지 숨기고 실제 상태와 활동은 유지한다', () => {
  const state = withViews(view({ key: 'a', sessionId: 'main' }), view({ key: 'b', sessionId: 'child', state: 'running' }))
  state.workspaces = ['/a']
  state.lists = { '/a': [meta('main'), { ...meta('child'), subagent: true }, meta('old')] }
  const main = sessionDisplay(state, sessionRoles(state.lists, { old: true }, true))
  expect(sessionList(main, ['child'], 'recent').pinned).toHaveLength(0)
  expect(deskRows(main).map((f) => f.row.sessionId)).toEqual(['main'])
  expect(main.selected).toBeNull()
  expect(activeSessions(main)).toHaveLength(0)
  expect(activeSessions(state)[0].key).toBe('b')
  expect(state.selected).toBe('b')
  const all = sessionDisplay(state, sessionRoles(state.lists, { old: true }, false))
  expect(deskRows(all).filter((f) => f.row.subagent)).toHaveLength(2)
  expect(deskRows(sessionDisplay(state, sessionRoles(state.lists, { child: false }, true)))).toHaveLength(3)
})

test('작업함에는 메인만 보기 상태에서도 하위 세션의 승인과 ChatGPT 앱 질문을 같이 표시한다', async () => {
  const { Inbox } = await import('./Inbox')
  const child = view({ key: 'child', dir: '/demo', title: '코드 확인', subagent: true, agent: 'codex', state: 'requires_action',
    pending: [{ kind: 'permission', id: 'confirm-id', toolName: 'Read', input: {} }] })
  const raw = withViews(child)
  const filtered = sessionDisplay(raw, sessionRoles(raw.lists, {}, true))
  expect(filtered.views.child).toBeUndefined()
  const html = renderToStaticMarkup(createElement(Inbox, { views: raw.views, select: vi.fn(), questions: [{
    id: 'desktop', agent: '@desktop', prompt: '확인 사항', updates: [{ kind: 'question', text: '어떻게 진행할까요?' }],
  } as never], restore: vi.fn(), close: vi.fn() }))
  expect(html).toContain('확인 대기 · 2')
  expect(html).toContain('코드 확인')
  expect(html).toContain('어떻게 진행할까요?')
  expect(html).toContain('data-answer="approve"')
  expect(html).toContain('data-answer="deny"')
})

test('원격 대화는 코드와 일반 링크를 표시하면서 외부 이미지와 로컬 경로를 열지 않는다', async () => {
  const { RemoteReply } = await import('./Chat')
  const html = renderToStaticMarkup(createElement(RemoteReply, { text: '**완료** [문서](https://example.com/) ![미리보기](https://private.example/p.png) [보안](file:///private/test.png)' }))
  expect(html).toContain('<strong>완료</strong>')
  expect(html).toContain('href="https://example.com/"')
  expect(html).not.toContain('<img')
  expect(html).not.toContain('private.example')
  expect(html).not.toContain('file:///')
})

test('Claude 세션은 과거 대화에서도 입력 폼을 표시한다', () => {
  const html = renderToStaticMarkup(createElement(Chat, {
    view: view({ agent: 'claude', sessionId: 'old' }), cli: 'Claude', model: '기본 모델', title: '대화', notice: null,
    picker: { clis: [], settings: { hidden: {} }, models: [], onPick: async () => {} }, opening: {},
    findAt: 0, list: true, rail: true, onCloseFind: vi.fn(), onToggleList: vi.fn(), onToggleRail: vi.fn(), onRewind: vi.fn(), onFork: vi.fn(),
  }))
  expect(html).not.toContain('읽기 전용')
  expect(html).toContain('class="composer"')
})

test('새 ACP의 임시 세션 번호가 있어도 첫 전송 전 초안은 새 세션으로 복구할 수 있다', async ({ onTestFinished }) => {
  const { bindDraft, eraseDraft } = await import('./Chat')
  const { getDraft } = await import('./draftShelf')
  vi.stubGlobal('window', { wwg: { writeDraft: vi.fn(async () => {}) } })
  onTestFinished(() => { vi.unstubAllGlobals() })
  const v = view({ key: 'new:scratch', sessionId: 'allocated', agent: 'codex' })
  bindDraft(v)
  seedDraft(v.key, '남은 글')
  expect(getDraft('session:new:scratch')).toMatchObject({ text: '남은 글', session: null, dir: '/a' })
  bindDraft({ ...v, entries: [{ kind: 'user', id: 'u', text: '전송한 글' }] })
  expect(getDraft('session:new:scratch')?.session).toBe('allocated')
  eraseDraft('session:new:scratch')
  expect(getDraft('session:new:scratch')).toBeUndefined()
})

test('자동 협업 담당 행이 따로 보이면 중복만 숨기고 승인 이동과 고정은 유지한다', () => {
  const state = { ...withViews(view({ key:'worker', subagent:true, sessionId:'w', state:'requires_action' }),
    view({ key:'other', state:'running' })), workspaces:['/a'] }
  const rows = sessionList(state, [], 'recent')
  expect(withoutTeamDuplicates(rows,[])).toBe(rows)
  const visible = withoutTeamDuplicates(rows,[{ key:'worker' }])
  expect(visible.folders[0].rows.map(r => r.key)).toEqual(['other'])
  expect(visible.folders[0].waiting).toBe(0)
  expect(visible.waiting).toHaveLength(0)
  expect(visible.working[0].row.key).toBe('other')
  expect(rows.waiting[0].row.key).toBe('worker')
  expect(rows.folders[0].waiting).toBe(1)
  const pinned = sessionList(state,['w'],'recent')
  expect(withoutTeamDuplicates(pinned,[{ key:'worker' }]).pinned[0].row.key).toBe('worker')
})

test('지난 담당 기록은 묶고 고정·작업 중·승인·읽지 않음·오류·선택한 행은 그대로 둔다', () => {
  const child = (key:string, fields:Partial<SessionView> = {}) => view({ key,sessionId:key,subagent:true,...fields })
  const state = { ...withViews(
    child('old1'),child('old2'),child('pin'),child('new'),child('picked'),
    child('busy',{ state:'running' }),child('pending',{state:'requires_action'}),child('failed',{state:'error'}),view()
  ), workspaces:['/a'], unread:{ new:true as const } }
  const rows = sessionList(state,['pin'],'recent')
  const compact = foldChildHistory(rows,'picked',[])
  expect(compact.folders[0]).toMatchObject({ historyCount:2,historyOpen:false })
  expect(compact.folders[0].rows.map(row=>row.key).sort()).toEqual(['busy','failed','k1','new','pending','picked'])
  expect(compact.pinned).toBe(rows.pinned)
  expect(compact.waiting).toBe(rows.waiting)
  expect(compact.working).toBe(rows.working)
  const expanded = foldChildHistory(rows,'picked',['/a'])
  expect(expanded.folders[0].rows).toBe(rows.folders[0].rows)
  expect(visibleRows(compact,[]).map(item=>item.row.key)).not.toContain('old1')
  expect(visibleRows(expanded,[]).map(item=>item.row.key)).toContain('old1')
})
