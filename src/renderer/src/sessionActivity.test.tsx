import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import { DEFAULT_MULTI } from '../../shared/multi'
import { SessionList } from './SessionList'
import { SessionSheet } from './SessionSheet'
import { ActiveSessions } from './ActiveSessions'
import { Tabs } from './Tabs'
import { Home } from './Home'
import { Rail } from './Rail'
import { hasComposer, releaseWorkerDraft, seedDraft, taskSeed } from './Chat'
import { SubagentPanel } from './SubagentPanel'
import { automaticChild, belongsToRun, sessionActivity, summaryRuns, waitingTargets } from './sessionActivity'
import type { SessionMeta, SessionView, SubagentRun } from '../../shared/types'
import { activeSessions, allRows, childHistory, conflictingSessionIds, initialState, matchesRecord, recentRows, reducer, rowsFor, sessionList, titleOf, visibleRows, type AppState } from './store'
import { findSessions, foundId, palettePage } from './shortcuts'
import { boardRows } from './workspace'

vi.mock('./Settings', () => ({ Gear: () => null }))

const view = (key: string, patch: Partial<SessionView> = {}): SessionView => ({
  key, sessionId: key, agent: 'codex', dir: '/project', title: key, state: 'idle', entries: [], streamingText: '',
  summary: { goal: null, todos: [], todoDone: 0, todoTotal: 0 }, tasks: [], pending: [], git: null, provider: null,
  model: null, effort: null, effortChoices: [], permissionMode: null, contextPercent: null, usage: null, allowRules: [],
  ...patch,
})
const meta = (sessionId: string, patch: Partial<SessionMeta> = {}): SessionMeta => ({
  sessionId, title: sessionId, agent: 'codex', dir: '/project', lastModified: 1, ...patch,
})
const state = (views: SessionView[], list: SessionMeta[] = []): AppState => ({
  ...initialState, workspaceStatus: 'ready', views: Object.fromEntries(views.map(v => [v.key, v])), lists: { '/project': list }, workspaces: ['/project'],
})
const patch = (s: AppState, key: string, data: Partial<SessionView>) =>
  reducer(s, { type: 'event', event: { type: 'patch', key, patch: data } })
const run: SubagentRun = { key: 'tool:child', agent: 'codex', title: '위임', sessionId: 'child', state: 'running', startedAt: 2 }
const request = { id: 'a', kind: 'permission' as const, toolName: 'Read', input: {} }
const task = { id: 't', status: 'running' as const, description: '백그라운드', kind: 'task' }

test('목록과 검색, 고정, 최근, 단축키 및 현황은 자식 기록과 열려 있는 자식 세션을 모두 제외한다', () => {
  const s = state([
    view('lead', { subagents: [run] }), view('child'), view('fresh-child', { parentKey: 'lead', sessionId: null }),
    view('child-2', { subagent: true, state: 'error' }), view('child-3', { teamId: 'T', teamRole: 'reviewer', state: 'running' }),
    view('child-4', { state: 'requires_action', pending: [request] }),
  ], [meta('child'), meta('child-2'), meta('child-4', { subagent: true }), meta('child-5', { subagent: true }), meta('lead')])
  s.unread = { 'child-2': true }
  s.selected = 'child-2'
  const pins = ['child', 'child-2', 'child-4', 'child-5', 'lead']
  const list = sessionList(s, pins, 'state')
  for (const rows of [list.pinned, list.working, visibleRows(list, []), allRows(s), recentRows(s, 10), findSessions(s, '')]) {
    expect(rows.map(f => f.row.key)).toEqual(['lead'])
  }
  expect(findSessions(s, 'child')).toEqual([])
  expect(list.waiting).toEqual([])
  expect(boardRows(allRows(s), pins, '', []).running).toHaveLength(1)
  expect(activeSessions(s).map(v => v.key)).toEqual(['lead'])
  expect(s.views.lead.state).toBe('idle')
  expect(s.views['child-4'].pending).toEqual([request])
})

test('하위 기록은 프로젝트와 무관하게 응답 요청, 실행 중인 대화, 최근 기록 순으로 찾는다', () => {
  const s = state([view('next',{dir:'/other',subagent:true,pending:[request]}),
    view('working',{dir:'/other',subagent:true,state:'running'})],
    [meta('old',{subagent:true,lastModified:10})])
  s.workspaces.push('/other')
  s.lists['/other'] = [meta('fresh',{dir:'/other',subagent:true,lastModified:30})]
  expect(childHistory(s).map(f=>f.row.sessionId)).toEqual(['next','working','fresh','old'])
  expect(allRows(s)).toEqual([])
})

test('메타데이터를 읽기 전 직접 분류한 열린 세션도 하위 기록 한 곳에만 남긴다', () => {
  const raw = state([view('lead'),view('open',{sessionId:'later',state:'running'})])
  const manual = { ...raw, roleOverrides:{ later:true } }
  for (const sample of [manual, { ...manual, lists:{'/project':[meta('later')]} }]) {
    expect(allRows(sample).map(f=>f.row.key)).toEqual(['lead'])
    expect(sessionList(sample,['later'],'recent').pinned).toEqual([])
    expect(activeSessions(sample)).toEqual([])
    expect(childHistory(sample).map(f=>[f.row.key,f.row.subagent])).toEqual([['open',true]])
    expect(sample.views.open.subagent).toBeUndefined()
  }
  expect(sessionList(raw,['later'],'recent').pinned.map(f=>f.row.key)).toEqual(['open'])
})

test('같은 번호를 쓴 다른 CLI와 워크트리의 일반 대화는 하위 기록으로 바뀌거나 제목이 섞이지 않는다', () => {
  const s = state([view('lead', { subagents: [run] }),
    view('opened', { sessionId: 'child' }),
    view('normal', { sessionId: 'child', agent: 'claude', state: 'running' }),
    view('branch', { sessionId: 'child', dir: '/worktree', workspace: '/project' }),
  ], [meta('child', { title: '담당자' }), meta('child', { agent: 'claude', title: '일반' }),
    meta('child', { title: '워크트리', dir: '/worktree' })])
  expect(rowsFor(s, '/project').map(r => [r.key, r.title])).toEqual([['lead', 'lead'], ['normal', '일반'], ['branch', '워크트리']])
  expect(titleOf(s, s.views.branch)).toBe('워크트리')
  expect(titleOf(s, s.views.normal)).toBe('일반')
  expect(childHistory(s).map(f => f.row.key)).toEqual(['opened'])
  expect(summaryRuns(s.views.lead, [run], s.views, sessionActivity(s))).toMatchObject([{ key: 'tool:child', state: 'running' }])
  expect(automaticChild(s, 'child')).toBe(true)
  expect(automaticChild(s, 'lead')).toBe(false)
  expect(automaticChild(state([view('member', { teamRole: 'reviewer' })]), 'member')).toBe(true)
})

test('예전 고정 번호가 두 CLI에서 겹쳐도 다른 대화는 프로젝트에서 사라지지 않는다', () => {
  const s = state([], [meta('same'), meta('same', { agent:'claude', title:'다른 원본' })])
  const list = sessionList(s, ['same'], 'recent')
  expect(list.pinned.map(item => item.row.agent)).toEqual(['codex'])
  expect(list.folders[0].rows.map(row => row.agent)).toEqual(['claude'])
  expect(visibleRows(list, []).map(item => item.row.agent)).toEqual(['codex', 'claude'])
  expect(boardRows(allRows(s), ['same'], '', []).pinned.map(item => item.row.agent)).toEqual(['codex'])
  expect(boardRows(allRows(s), ['same'], '다른 원본', []).pinned).toEqual([])
})

test('같은 워크트리 원본을 여러 경로에서 읽어도 전체 검색과 하위 기록에는 열린 대화 하나만 표시한다', () => {
  const worktree = { branch:'review', path:'/tree' }
  const s = state([view('lead', { sessionId:'same', dir:'/tree', workspace:'/project', worktree, state:'running' })],
    [meta('same',{dir:'/tree',worktree}),meta('same',{dir:'/tree',worktree}),meta('child',{dir:'/tree',worktree,subagent:true})])
  s.workspaces.unshift('/tree')
  s.lists['/tree'] = [meta('same',{dir:'/tree'}),meta('child',{dir:'/tree',subagent:true})]
  expect(allRows(s).map(f => f.row.key)).toEqual(['lead'])
  expect(findSessions(s,'').map(f => f.row.key)).toEqual(['lead'])
  expect(childHistory(s).map(f => f.row.sessionId)).toEqual(['child'])
  expect(sessionList(s, ['same'], 'recent').pinned.map(f => f.row.key)).toEqual(['lead'])
  expect(sessionList(s, [], 'recent').working.map(f => f.row.key)).toEqual(['lead'])
})

test('같은 원본을 다시 연결하는 동안 하위 분류와 대기 요청을 이전 화면이 가리지 않는다', () => {
  const s = state([
    view('old', { sessionId:'same', state:'running' }),
    view('lead', { sessionId:'same' }),
    view('old-worker', { sessionId:'child' }),
    view('worker', { sessionId:'child', parentKey:'lead', pending:[request] }),
    view('fresh-1', { sessionId:null, state:'running' }),
    view('fresh-2', { sessionId:null, state:'running' }),
  ], [meta('same'), meta('child')])
  const list = sessionList(s, [], 'state')
  expect(list.waiting.map(f => f.row.key)).toEqual(['lead'])
  expect(list.working.map(f => f.row.key)).toEqual(['fresh-2', 'fresh-1'])
  expect(allRows(s).map(f => f.row.key)).toEqual(['fresh-2', 'fresh-1', 'lead'])
  expect(activeSessions(s).map(v => v.key)).toEqual(['lead', 'fresh-1', 'fresh-2'])
  expect(childHistory(s).map(f => f.row.key)).toEqual(['worker'])
  expect(findSessions(s,'old-worker')).toEqual([])
})

test('같은 번호라도 선택한 기록만 검색·열기·오류를 공유하고 다른 대화의 응답은 거부한다', () => {
  const worktree = { branch:'review', path:'/branch' }
  let s = state([], [meta('same'), meta('same',{ agent:'claude' }), meta('same',{ dir:'/branch', worktree })])
  const results = findSessions(s,'')
  const ids = results.map(foundId)
  expect(new Set(ids).size).toBe(3)
  expect(palettePage(results,50,ids[1]).current).toBe(1)
  s = reducer(s,{type:'opening',id:ids[2]})
  expect(allRows(s).map(f=>f.row.opening)).toEqual([undefined, undefined, true])
  s = reducer(s,{type:'openFailed',id:ids[2],error:'기록이 다릅니다.'})
  expect(allRows(s).map(f=>f.row.opening)).toEqual([undefined, undefined, '기록이 다릅니다.'])
  const record = view('same',{ dir:'/branch', workspace:'/project', worktree })
  expect(results.map(f=>matchesRecord(f,record))).toEqual([false,false,true])
  for (const fields of [{ agent:'claude' },{ workspace:'/elsewhere' },{ dir:'/unrelated-branch' },{ sessionId:'other' }]) {
    expect(matchesRecord(results[2],{ ...record, ...fields })).toBe(false)
  }
})

test('여러 원본이 같은 번호를 쓸 때에만 잘못된 관리 동작을 차단한다', () => {
  const render = (s: AppState) => renderToStaticMarkup(<SessionSheet sessionId="same" title="담당자" pinned={false}
    conflict={conflictingSessionIds(s).has('same')} onClose={vi.fn()} onChanged={vi.fn()} onTogglePin={vi.fn()} />)
  const shared = state([view('same')],[meta('same'),meta('same')])
  expect(render(shared)).toContain('영구 삭제')
  const other = view('child',{sessionId:'same',subagent:true,agent:'claude'})
  const conflict = render(state([other],[meta('same')]))
  expect(conflict).toContain('같은 번호의 기록')
  expect(conflict).toContain('닫기')
  expect(conflict).not.toMatch(/이름 저장|영구 삭제|보관|고정/)
})

test('다른 대화가 예전 키를 쓰더라도 같은 폴더와 CLI의 하위 승인만 한 줄로 연결한다', () => {
  const lead = view('lead', { subagents: [run] })
  const other = view(run.key, { agent: 'claude', sessionId: 'child' })
  const child = view('reopened', { sessionId: 'child', pending: [request] })
  const s = state([lead, other, child])
  const activity = sessionActivity(s)
  expect(activity.target(lead, run)).toBe('reopened')
  expect(activity.childKeys).toEqual(new Set(['reopened']))
  expect(activity.state(lead)).toBe('requires_action')
  expect(belongsToRun(lead, run, other)).toBe(false)
  expect(belongsToRun(lead, run, { ...child, dir: '/another' })).toBe(false)
  expect(belongsToRun(lead, run, { ...child, parentKey: 'not-lead' })).toBe(false)
  expect(summaryRuns(lead, [run, { ...run, key: child.key }], s.views, activity)).toMatchObject([
    { key: child.key, state: 'requires_action' },
  ])
  expect(sessionActivity(state([lead, other])).target(lead, run)).toBeUndefined()
})

test('실시간 자식·작업·위임 중 마지막 실행이 끝나면 부모 활동도 해제하고 중복 집계하지 않는다', () => {
  let s = state([
    view('lead', { tasks: [task], subagents: [run] }),
    view('left', { parentKey: 'lead', state: 'running' }),
    view('right', { parentKey: 'lead', state: 'running' }),
    view('other', { state: 'running' }),
  ])
  expect(activeSessions(s).map(v => v.key)).toEqual(['lead', 'other'])
  s = patch(s, 'left', { state: 'idle' })
  s = patch(s, 'right', { state: 'error' })
  expect(activeSessions(s).map(v => v.key)).toEqual(['lead', 'other'])
  s = patch(s, 'lead', { tasks: [{ ...task, status: 'completed' }] })
  expect(rowsFor(s, '/project').find(r => r.key === 'lead')?.state).toBe('running')
  const before = s.rowVersion
  s = patch(s, 'lead', { subagents: [{ ...run, state: 'idle', endedAt: 7 }] })
  expect(s.rowVersion).toBeGreaterThan(before)
  expect(activeSessions(s).map(v => v.key)).toEqual(['other'])
  expect(rowsFor(s, '/project').find(r => r.key === 'lead')?.state).toBe('idle')
})

test('실행 목록을 계산한 뒤 정리된 세션은 단축키 대상에 남지 않는다', () => {
  const s = state([view('closing', { state:'running' }),view('lead'),view('worker', { parentKey:'lead', tasks:[task] })])
  const activity = sessionActivity(s)
  const closed = reducer(s, { type:'event', event:{ type:'gone', key:'closing' } })
  expect(activeSessions(closed, activity).map(v=>v.key)).toEqual(['lead'])
  expect(sessionList(closed, [], 'state', activity).working.map(f=>f.row.key)).toEqual(['lead'])
})

test('직접 위임의 다음 질문이 자동 전송될 때는 두 차례 사이에 활동과 새 결과를 바꾸지 않는다', () => {
  const item = { id:'next', preview:'이어서', images:0, effort:null }
  const broken = { ...item, id:'bad', issue:'첨부 오류' }
  const childRun = { ...run, key:'worker', sessionId:'worker' }
  let s = state([view('lead', { subagents:[childRun] }),
    view('worker', { parentKey:'lead', state:'running', outbox:{items:[broken,item]} })])
  s = patch(s, 'worker', { state:'idle' })
  expect(activeSessions(s).map(v=>v.key)).toEqual(['lead'])
  expect(s.unread).toEqual({})
  expect(summaryRuns(s.views.lead,[childRun],s.views,sessionActivity(s))).toMatchObject([
    { key:'worker', state:'running', queueLabel:'미전송 1개 · 대기 1개' },
  ])
  const version = s.rowVersion
  s = patch(s,'worker',{ outbox:{ items:[broken,item], paused:'보류' } })
  expect(s.rowVersion).toBeGreaterThan(version)
  expect(activeSessions(s)).toEqual([])
  expect(s.unread).toEqual({lead:true})
  s = reducer(s, { type:'select', key:'lead' })
  s = patch(s, 'worker', { outbox:{ items:[broken,item] } })
  expect(activeSessions(s).map(v=>v.key)).toEqual(['lead'])
  s = patch(s, 'worker', { outbox:{ items:[broken] } })
  expect(activeSessions(s)).toEqual([])
  expect(s.unread).toEqual({})
  // 일반 세션에서 저장한 대기 글만으로 실행 상태를 만들어 내지 않는다.
  expect(activeSessions(state([view('ordinary',{ outbox:{items:[item]} })]))).toEqual([])
})

test('지난 협업의 담당자를 읽기만 하면 요약은 그대로이고 다시 실행한 동안에만 활동과 요청을 모은다', () => {
  let s = state([view('lead'),view('worker',{subagent:true}),view('reviewer',{subagent:true})])
  const inspect = (key: string) => reducer(s, {type:'inspectWorker', key, parent:'lead'})
  s = inspect('worker')
  s = inspect('reviewer')
  expect(inspect('worker')).toBe(s)
  const assigned = () => summaryRuns(s.views.lead,[],s.views,sessionActivity(s)).map(run=>run.key)
  expect(assigned()).toEqual([])
  expect(s.views.worker.parentKey).toBeUndefined()
  s = patch(s,'worker',{tasks:[task]})
  s = patch(s,'reviewer',{pending:[request]})
  expect(assigned()).toEqual(['reviewer','worker'])
  expect(activeSessions(s).map(v=>[v.key,v.state])).toEqual([['lead','requires_action']])
  expect(waitingTargets('lead',s.views,sessionActivity(s))).toEqual(['reviewer'])
  s = patch(s,'reviewer',{pending:[]})
  expect(assigned()).toEqual(['worker'])
  expect(s.unread).toEqual({})
  s = patch(s,'worker',{tasks:[]})
  expect(activeSessions(s)).toEqual([])
  expect(assigned()).toEqual([])
  expect(s.unread).toEqual({lead:true})
  s = reducer(s,{type:'event',event:{type:'gone',key:'worker',unloaded:true}})
  expect(s.workerParents?.has('worker')).toBe(false)
  s = reducer(s,{type:'event',event:{type:'gone',key:'lead'}})
  expect(s.workerParents?.size).toBe(0)
})

test('다른 폴더와 워크트리, 다른 팀 또는 직접 위임의 연결은 덮어쓰지 않는다', () => {
  const s = state([view('lead'),view('other'),view('direct',{subagent:true,parentKey:'other'}),
    view('tree',{subagent:true,dir:'/branch',workspace:'/project'}),view('folder',{subagent:true,dir:'/elsewhere'}),
    view('assigned',{subagent:true,teamId:'B'})])
  for (const key of ['other','direct','tree','folder','assigned','gone']) {
    expect(reducer(s,{type:'inspectWorker',key,parent:'lead'})).toBe(s)
  }
})

test('다른 대화를 보는 동안 마지막 하위 작업이 끝날 때에만 부모에 새 결과를 남긴다', () => {
  let s = state([view('lead', { state:'running' }), view('first', { parentKey:'lead', state:'running' }),
    view('last', { parentKey:'lead', tasks:[task] }), view('elsewhere')])
  s.selected = 'elsewhere'
  s = patch(s, 'lead', { state:'idle' })
  s = patch(s, 'first', { state:'idle' })
  expect(s.unread).toEqual({})
  expect(sessionList(s, [], 'recent')).toMatchObject({ waiting:[], working:[{row:{key:'lead'}}] })
  const done = patch(s, 'last', { tasks:[] })
  expect(done.unread).toEqual({lead:true})
  expect(sessionList(done, [], 'recent')).toMatchObject({ waiting:[{row:{key:'lead',unread:true}}], working:[] })
  const read = reducer(done, { type:'select', key:'lead' })
  expect(sessionList(read, [], 'recent').waiting).toEqual([])
  expect(patch({...s, selected:'lead'}, 'last', { tasks:[] }).unread).toEqual({})
})

test('기존 미확인 표시가 있어도 새 하위 작업 중에는 작업 중에만 집계한다', () => {
  const s = state([view('lead'), view('child', {parentKey:'lead',state:'running'})])
  s.unread.lead = true
  expect(sessionList(s, [], 'recent')).toMatchObject({ waiting:[], working:[{row:{key:'lead'}}] })
  expect(boardRows(allRows(s), [], '', [])).toMatchObject({ waiting:[], running:[{row:{key:'lead'}}] })
})

test('협업 대기 중인 부모만 표시하고 하위 승인에 응답하면 다른 실행 상태를 복원한다', () => {
  let s = state([view('lead', { teamId: 'T', teamRole: 'lead' }),
    view('worker', { teamId: 'T', teamRole: 'worker', subagent: true, pending: [request] }),
    view('qa', { teamId: 'T', subagent: true, state: 'running' })])
  const list = sessionList(s, [], 'recent')
  expect(list.waiting).toMatchObject([{ row: { key: 'lead', state: 'requires_action', badge: '하위 승인' } }])
  expect(list.working).toHaveLength(0)
  expect(activeSessions(s)).toMatchObject([{ key: 'lead', state: 'requires_action' }])
  s = patch(s, 'worker', { pending: [] })
  expect(sessionList(s, [], 'recent').working.map(f => f.row.key)).toEqual(['lead'])
  s = patch(s, 'qa', { state: 'idle' })
  expect(activeSessions(s)).toMatchObject([{ key: 'lead', state: 'running' }])
  s = patch(s, 'lead', { teamId: undefined, teamRole: undefined, teamResult: { status: 'done', text: '완료' } })
  expect(activeSessions(s)).toEqual([])
})

test('확인 필요 한 행에서 상위 요청과 같은 번호를 쓰는 여러 하위 요청을 각각 찾는다', () => {
  let s = state([view('lead', { pending: [request] }),
    view('a', { parentKey: 'lead', pending: [request] }), view('b', { parentKey: 'lead', state: 'running' }),
    view('c', { parentKey: 'lead', pending: [request] }), view('other', { pending: [request] })])
  const targets = () => waitingTargets('lead', s.views, sessionActivity(s))
  expect(targets()).toEqual(['lead', 'a', 'c'])
  expect(sessionList(s, [], 'state').waiting.find(item => item.row.key === 'lead')?.row.badge).toBe('응답 3건')
  s = patch(s, 'lead', { pending: [] })
  expect(targets()).toEqual(['a', 'c'])
  expect(sessionList(s, [], 'state').waiting.find(item => item.row.key === 'lead')?.row.badge).toBe('하위 응답 2건')
  s = patch(s, 'a', { pending: [] })
  expect(targets()).toEqual(['c'])
  expect(waitingTargets('gone', s.views, sessionActivity(s))).toEqual([])
})

test('상위만 복원해도 아직 열지 않은 위임 요청을 찾고, 상세를 열면 실제 요청으로 대체한다', () => {
  const a: SubagentRun = { ...run, key: 'sub:a', state: 'requires_action', sessionId: 'a' }
  const b: SubagentRun = { ...a, key: 'sub:b', sessionId: 'b' }
  let s = state([view('lead', { subagents: [a, b, { ...b, key: 'sub:copy' }] })])
  const targets = () => waitingTargets('lead', s.views, sessionActivity(s))
  const badge = () => sessionList(s, [], 'state').waiting[0]?.row.badge
  expect(targets()).toEqual(['sub:a', 'sub:b'])
  expect(badge()).toBe('하위 응답 2건')
  expect(activeSessions(s).map(v => v.key)).toEqual(['lead'])
  s = reducer(s, { type: 'opened', view: view('restored', { sessionId: 'a', parentKey: 'lead', pending: [request] }) })
  expect(targets()).toEqual(['restored', 'sub:b'])
  expect(badge()).toBe('하위 응답 2건')
  s = patch(s, 'restored', { pending: [] })
  expect(targets()).toEqual(['sub:b'])
  expect(badge()).toBe('하위 응답 대기')
  s = patch(s, 'lead', { subagents: [{ ...b, state: 'idle' }] })
  expect(sessionActivity(s).unopenedRequests.size).toBe(0)
  expect(activeSessions(s)).toEqual([])
})

test('도구가 부모에 올린 승인과 기록이 없는 위임은 별도 승인으로 집계하지 않는다', () => {
  const s = state([view('lead', { pending: [request], subagents: [
    { ...run, state: 'requires_action' },
    { ...run, key: 'sub:new', state: 'requires_action', sessionId: null },
  ] })])
  expect(sessionActivity(s).unopenedRequests.size).toBe(0)
  expect(waitingTargets('lead', s.views, sessionActivity(s))).toEqual(['lead'])
  expect(sessionList(s, [], 'state').waiting[0].row.badge).toBe('승인')
})

test('대기 목록을 다시 받을 때 내용이 같고 계속 열려 있던 질문만 입력을 유지한다', () => {
  const question = { kind:'question' as const, id:'q', questions:[{question:'선택',header:'',multiSelect:false,options:[]}] }
  let s = state([view('lead', { pending:[request,question] })])
  s = patch(s, 'lead', { pending:[structuredClone(question)] })
  expect(s.views.lead.pending[0]).toBe(question)
  const changed = { ...question, questions:[{ ...question.questions[0], question:'다른 질문' }] }
  s = patch(s, 'lead', { pending:[changed] })
  expect(s.views.lead.pending[0]).toBe(changed)
  s = patch(s, 'lead', { pending:[] })
  s = patch(s, 'lead', { pending:[structuredClone(changed)] })
  expect(s.views.lead.pending[0]).not.toBe(changed)
})

test('실행·승인·연결 정보만 목록을 갱신하고 하위 토큰만 바뀔 때는 유지한다', () => {
  let s = state([view('lead'), view('child')])
  for (const data of [{ tasks: [task] }, { tasks: [] }, { parentKey: 'lead' }, { subagents: [run] }]) {
    const next = patch(s, 'child', data)
    expect(next.rowVersion).toBeGreaterThan(s.rowVersion)
    s = next
  }
  expect(patch(s, 'child', { subagents: [{ ...run, turnUsageInterim: true }] }).rowVersion).toBe(s.rowVersion)
})


test('독립 렌더링에서도 부모만 모아 보여 주고 오른쪽 요약·패널에서 직접 위임 승인에 접근한다', () => {
  const lead = view('lead', { title:'세션 제목' })
  const child = view('child', { title:'승인을 기다리는 담당자', parentKey:'lead', pending:[request], state:'requires_action' })
  const s = state([lead, view('other', { state:'running' }), view('doing', { parentKey:'lead', state:'running' }), child], [meta('child')])
  const pins = ['child']
  const activity = sessionActivity(s)
  const noop = vi.fn()
  const html = renderToStaticMarkup(<>
    <SessionList state={s} update={{ channel:'stable', phase:'idle' }} providers={{ providers:[], folders:{} }}
      rows={sessionList(s,pins,'recent',activity)} agents={[]} pins={pins} closed={[]} sort="recent" multi={DEFAULT_MULTI}
      usage={null} width={240} maxWidth={400} onWidth={noop} hidden={false}
      newSession={{ target:{dir:'/project',options:undefined}, onPick:noop, onWorktree:noop }}
      onOpen={noop} onSelect={noop} onAddWorkspace={noop} onRemoveWorkspace={noop} onFolderProvider={noop}
      onShowUsage={noop} onShowHarnesses={noop} onShowSettings={noop} onShowUpdate={noop} onFind={noop}
      onSort={noop} onHome={noop} onManage={noop} onToggleFolder={noop} run={noop}/>
    <Home notice={null} state={s} pins={pins} onOpen={noop} onSelect={noop} onAddWorkspace={noop}/>
    <Tabs state={s} activity={activity} keys={['lead']} onHome={noop} onSelect={noop} onHide={noop}/>
    <ActiveSessions state={s} onSelect={noop}/>
  </>)
  expect(html).not.toMatch(/승인을 기다리는 담당자|>child<|>doing<|folder-pinned/)
  expect(html).toContain('하위 승인')
  expect(html.match(/class="active-row"/g)).toHaveLength(2)
  expect(html).toMatch(/session-tab".*dot-requires_action/)
  const runs = summaryRuns(lead,[],s.views,activity)
  expect(runs.map(r=>r.key)).toEqual(['child','doing'])
  const summary = renderToStaticMarkup(<Rail view={{...lead,subagents:runs}} displayState={activity.state(lead)}
    modelState={{models:[],status:null,failed:false,retry:noop}} mode="summary" onMode={noop} onResult={noop}
    clis={[]} hidden={[]} onOpenSubagent={noop}/>)
  expect(summary).toContain('rail-state-requires_action')
  expect(summary).toContain('승인을 기다리는 담당자 · 승인·질문 보기')
  expect(summary.match(/class="subagent-row"/g)).toHaveLength(2)
  const panel = renderToStaticMarkup(<SubagentPanel view={child} cli="테스트 CLI" onClose={noop} onOpenMain={noop}/>)
  expect(panel).toContain('data-session-key="child"')
  expect(panel).toContain('data-answer="approve"')
  expect(panel).toContain('data-answer="deny"')
})

test('실행 중인 위임 도구의 기록은 입력과 중단을 허용하지 않고 대기 중인 실행 상태를 유지한다', () => {
  const child = view('child', { subagent:true })
  const html = renderToStaticMarkup(<SubagentPanel view={child} cli="테스트 CLI" onClose={vi.fn()} onOpenMain={vi.fn()} meterState="running"/>)
  expect(html).toContain('실행 중')
  expect(html).not.toContain('<textarea')
  expect(html).not.toContain('중단')
})


test('내용이 남은 담당자 초안은 보존하고 패널에서 비운 초안만 메모리 정리를 허용한다', () => {
  seedDraft('qa-empty', '')
  seedDraft('qa-keep', '이어서 쓰기')
  expect(hasComposer('qa-empty')).toBe(false)
  expect(hasComposer('qa-keep')).toBe(true)
  releaseWorkerDraft('qa-empty')
  releaseWorkerDraft('qa-keep')
  expect(taskSeed('qa-keep')).toBe('이어서 쓰기')
  seedDraft('qa-empty', '새 지시')
  expect(taskSeed('qa-empty')).toBe('새 지시')
})
