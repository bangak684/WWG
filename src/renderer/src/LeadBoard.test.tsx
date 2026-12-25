import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import type { Job, TeamBoard } from '../../shared/desk'
import type { SessionView } from '../../shared/types'
import { LeadBoard, LeadPlans, plansFor, PlanReply, memberResult, sidebarTeam, teamRail, TeamActivities, TeamReply } from './LeadBoard'
import { teamOutput } from '../../shared/team-activity'

const board: TeamBoard = { parallel: 2, tasks: [
  { id: 1, title: '검색 API', kind: 'heavy', task: '로직 수정', scope: ['api'], after: [] },
  { id: 2, title: '검색 화면', kind: 'front', task: '폼 연결', scope: ['ui'], after: [1] },
] }
const identity = { dir:'/project', agent:'codex' }
const root = { id: 'A', group: 'A', key: 'lead', ...identity, worktree:false, team: { stage: 'build', board, round: 0, limit: 1 }, status: 'running' } as Job
const job = { id: 'B', group: 'A', key: 'worker', step: { stage: 'build', taskId: 1 }, status: 'waiting', roleName: '헤비 워커', agent: 'claude', updates: [] } as unknown as Job

test('배정, 승인, 선행 작업 대기와 재시도 시 마지막 상태를 표시한다', () => {
  const render = (jobs: Job[]) => renderToStaticMarkup(<LeadBoard root={root} jobs={jobs} views={{ worker: {} as SessionView }} open={vi.fn()} rail />)
  const html = render([root, job])
  expect(html).toContain('승인·답변 필요')
  expect(html).toContain('선행 작업 대기')
  expect(html).toContain('검색 API')
  expect(html).toContain('헤비 워커 · Claude Code')
  expect(html).toContain('프론트 워커 · ui · 선행 #1')
  const next = render([root, job, { ...job, step: { ...job.step!, fallback: true }, status: 'done', usedModel: '대체 모델' }])
  expect(next).toContain('대체 실행')
  expect(next).toContain('대체 모델')
  expect(next).not.toContain('승인·답변 필요')
  expect(next).not.toContain('선행 작업 대기')
  expect(next).toContain('1 / 2 구현')
})

test('범위 확인은 구현 완료로 세지 않고 동시 실행과 대기 사유를 구별한다', () => {
  const tasks = board.tasks.map((t,i) => ({ ...t,scope:['.'],writes:[i ? 'src/ui.ts' : 'src/api.ts'],after:[] as number[] }))
  const record = { ...root,team:{ ...root.team!,board:{ ...board,tasks } } }
  const running = { ...job, status:'running' as const }
  const peer = { ...running,id:'C',step:{...running.step!,taskId:2} }
  const render = (jobs: Job[]) => renderToStaticMarkup(<LeadBoard root={record} jobs={jobs} views={{}} open={vi.fn()} />)
  const html = render([running,peer])
  expect(html).toContain('2명 동시 실행 중')
  expect(html).toContain('src/api.ts')
  expect(html).not.toContain('프로젝트 전체')
  const checking = { ...running,step:{ ...running.step!,stage:'inspect' as const } }
  expect(render([checking])).toContain('수정 범위 확인 중')
  expect(render([{ ...checking,status:'done' }])).toContain('0 / 2 구현')
  record.team.board.parallel = 1
  expect(render([running])).toContain('자리 대기')
  Object.assign(tasks[1],{ after:[1],conflicts:[1] })
  expect(render([running])).toContain('수정 범위 겹침 #1')
  expect(render([running])).not.toContain('선행 작업 대기')
})

test('현재 리드의 실제 계획 응답에만 작업별 목록을 보여 준다', () => {
  const jobs: Job[] = [root, { ...job, step: { stage: 'plan', round: 0 }, answer: '계획 원본' }]
  const render = (key: string) => renderToStaticMarkup(<LeadPlans.Provider value={plansFor(jobs,{ ...identity,key,sessionId:null })}>
    <PlanReply text="계획 원본">일반 답변</PlanReply>
  </LeadPlans.Provider>)
  expect(render('other')).toBe('일반 답변')
  expect(render('lead')).toContain('작업 2개')
  expect(render('lead')).toContain('폼 연결')
  expect(render('lead')).toContain('계획 원본')
})

test('일반 채팅의 팀 상태는 발급한 ID와 대화가 모두 맞을 때만 열리며 완료 후 접힌다', () => {
  const record = { ...root, team: { ...root.team!, decisionId:'plan' }, sessionId:'s', created:0, updated:4200 }
  const content = (key: string, sessionId: string | null, item: Job) => renderToStaticMarkup(
    <TeamActivities jobs={[item, job]} leader={{ ...identity,key, sessionId }} views={{}} open={vi.fn()}>
      <TeamReply id="plan" fallback="안내문" />
    </TeamActivities>)
  expect(content('lead',null,record)).toContain('리드가 나눈 작업 2개')
  expect(content('다른 키','s',record)).toContain('승인·답변 필요')
  expect(content('다른 키','t',record)).toContain('안내문')
  const done = content('lead',null,{ ...record,status:'done',team:{ ...record.team, outcome:'pass' } })
  expect(done).toContain('검토·테스트 통과')
  expect(done).toContain('4초')
  expect(done).not.toContain('검색 API')
})

test('완료한 역할은 저장한 수치, 진행 중인 역할은 같은 차례의 실시간 출력만 집계한다', () => {
  const step = { stage:'build' as const, round:0, turnId:'before', meter:{ output:15 } }
  const done = { ...job, role:'worker', step, status:'done' as const }
  const current = { ...job, role:'worker', step: { ...step, turnId:'current' } }
  const pending = { ...job, role:'qa', key:'missing' }
  const currentView = { turnId:'current', state:'running', turnLive:{ outputTokens:20, estimated:true, phase:'answer' } } as SessionView
  expect(teamOutput([done,current,pending],{ worker:currentView })).toBe('담당자 출력 약 35 토큰 · 2/3건 집계')
  expect(teamOutput([done,current],{ worker:{ ...currentView,turnId:'next' } })).toBe('담당자 출력 15 토큰 · 1/2건 집계')
})

test('사이드바에 현재 팀의 담당자만 표시하고 같은 세션의 재수정은 한 줄로 갱신한다', () => {
  const view = { ...identity, key:'lead', teamId:'A' } as SessionView
  const views = { worker: { pending:[], sessionId:'child' } as unknown as SessionView }
  const worker = { ...job, role:'build', created:10 }
  const retry = { ...worker, id:'C', created:12, step:{ ...worker.step!, stage:'fix' as const,round:1 },status:'running' as const }
  const jobs = [root,worker,{ ...worker,group:'elsewhere' },retry]
  expect(sidebarTeam(view,jobs,views)).toMatchObject([{ key:'worker',sessionId:'child',state:'running',startedAt:12,title:'헤비 워커 · 검색 API · 재수정 1회' }])
  expect(sidebarTeam({ ...view,subagent:true },jobs,views)).toEqual([])
  expect(sidebarTeam({ ...view,teamId:undefined },jobs,views)).toEqual([])
})

test('조사 모드에서는 교차 검토와 조사 결과만 안내하며 구현·재수정·테스트를 표시하지 않는다', () => {
  const record: Job = { ...root, team:{ ...root.team!, stage:'review', board:{ ...board, inspect:true }, decisionId:'research' }, created:10, updated:2200 }
  const live = renderToStaticMarkup(<LeadBoard root={record} jobs={[]} views={{}} open={vi.fn()} inline />)
  expect(live).toContain('조사 전용')
  expect(live).toContain('근거 교차 검토')
  expect(live).toContain('0 / 2 조사')
  expect(live).not.toMatch(/구현|재수정|테스트/)
  const done = { ...record,status:'done' as const,team:{ ...record.team!, outcome:'pass' as const } }
  const recap = renderToStaticMarkup(<TeamActivities jobs={[done]} leader={{ ...identity,key:'lead',sessionId:null }} views={{}} open={vi.fn()}>
    <TeamReply id="research" fallback="조사" />
  </TeamActivities>)
  expect(recap).toContain('조사·교차 검토 완료')
  expect(recap).not.toContain('테스트')
})

test('이전 협업도 같은 대화에서만 접힌 결과를 표시한다', () => {
  const earlier = [{ ...identity,worktree:false,id:'old',decisionId:'ticket',count:2,sessionId:'sid',status:'done' as const,created:0,updated:2000,summary:'조사·교차 검토 완료' }]
  const render = (sessionId:string,source = identity) => renderToStaticMarkup(<TeamActivities earlier={earlier} leader={{ ...source,key:'new',sessionId }} views={{}} open={vi.fn()}>
    <TeamReply id="ticket" fallback="요청" />
  </TeamActivities>)
  expect(render('sid')).toContain('팀 작업 2개')
  expect(render('sid')).toContain('조사·교차 검토 완료')
  expect(render('other')).not.toContain('lead-recap')
  expect(render('sid',{ ...identity,agent:'other' })).not.toContain('lead-recap')
  expect(render('sid',{ ...identity,dir:'/other' })).not.toContain('lead-recap')
})

test('동일한 세션 번호가 있어도 다른 CLI, 폴더와 워크트리의 카드와 계획은 연결하지 않는다', () => {
  const source = { ...root,sessionId:'same',team:{ ...root.team!,decisionId:'abc' } }
  const jobs = [source,{ ...job,step:{ stage:'plan' as const,round:0 },answer:'이전 계획' }]
  const valid = { ...identity,key:'lead',sessionId:'same' }
  const sources = [
    { ...valid,agent:'claude' }, { ...valid,dir:'/next' }, { ...valid,sessionId:'different' },
    { ...valid,workspace:'/another' }, { ...valid,worktree:{ branch:'new' } as SessionView['worktree'] },
  ]
  for (const leader of sources) {
    const html = renderToStaticMarkup(<TeamActivities jobs={jobs} leader={leader} views={{}} open={vi.fn()}>
      <TeamReply id="abc" fallback="다른 대화" />
    </TeamActivities>)
    expect(html).toContain('다른 대화')
    expect(html).not.toContain('lead-board')
    expect(plansFor(jobs,leader).size).toBe(0)
  }
})

test('결과에는 검토 대상과 판정만 읽기 쉽게 표시하고 원문과 오류는 보존한다', () => {
  const answer = '페이지 오류\r\nWWG_FIX: 1, 2\r\nWWG_VERDICT: FIX\r\n'
  const check = { ...job,answer,step:{ stage:'review' as const,round:0,verdict:'fix' as const } }
  expect(memberResult(check)).toBe('페이지 오류\n수정 요청 대상 · #1, #2')
  expect(memberResult({ ...check,answer:'WWG_VERDICT: PASS',step:{ ...check.step,verdict:'pass' } })).toBe('통과')
  expect(memberResult({ ...check,answer:'WWG_VERDICT: FIX\n본문' })).toBe('WWG_VERDICT: FIX\n본문')
  expect(memberResult({ ...job,answer })).toBe(answer)
  expect(memberResult({ ...check,error:'검증 실패' })).toBe('검증 실패')
})

test('완료한 카드의 합계에는 같은 팀의 첫 시도, 재수정과 검증만 포함한다', () => {
  const first = { ...job,role:'worker',status:'done' as const,step:{ ...job.step!,round:0,meter:{ output:10 } } }
  const fix = { ...first,id:'fix',step:{ ...first.step,stage:'fix' as const,round:1,meter:{output:7} } }
  const review = { ...first,id:'check',role:'review',step:{ stage:'review' as const,round:1,meter:{output:5} } }
  const jobs = [first,fix,review,{ ...first,group:'unrelated' },{ ...first,role:undefined }]
  const record = { ...root, status:'done' as const, team:{ ...root.team!, decisionId:'done' },created:0,updated:1000 }
  const html = renderToStaticMarkup(<LeadBoard root={record} jobs={jobs} views={{}} open={vi.fn()} />)
  expect(html).toContain('담당자 출력 22 토큰')
  const recap = renderToStaticMarkup(<TeamActivities jobs={[record,...jobs]} leader={{ ...identity,key:'lead',sessionId:null }} views={{}} open={vi.fn()}>
    <TeamReply id="done" fallback="완료" />
  </TeamActivities>)
  expect(recap).toContain('담당자 출력 22 토큰')
  const expanded = renderToStaticMarkup(<LeadBoard root={record} jobs={jobs} views={{}} open={vi.fn()} inline />)
  expect(expanded).not.toContain('담당자 출력')
  expect(expanded).toContain('검색 API')
})

test('현재 자동 협업의 목표·담당·승인·검증을 요약하고 기존 대화는 보존한다', () => {
  const leader = { ...identity, key:'lead', teamId:'A', state:'idle', sessionId:null, entries:[],
    summary:{ goal:'첫 질문', todos:[], todoDone:0, todoTotal:0 } } as unknown as SessionView
  const record: Job = { ...root, prompt:'두 부분 수정', status:'waiting', team:{ ...root.team!, decisionId:'abc' } }
  const result = teamRail(leader,[record,job])
  expect(result?.state).toBe('requires_action')
  expect(result?.summary).toMatchObject({ goal:'두 부분 수정', todoTotal:4, todoDone:0 })
  expect(result?.summary.todos[0]).toEqual({ content:'검색 API · 승인·답변 필요', status:'in_progress' })
  expect(leader.summary.goal).toBe('첫 질문')
  expect(leader.state).toBe('idle')
  expect(teamRail(leader,[root,job])).toBe(leader)
  expect(teamRail(leader,[{ ...record, dir:'/other' },job])).toBe(leader)
  expect(teamRail(leader,[{ ...record, id:'old' },job])).toBe(leader)
})

test('완료된 조사에는 해당 위임의 교차 검토만 남으며 다음 대화에 재사용하지 않는다', () => {
  const leader = { ...identity, key:'lead', state:'idle', sessionId:null, teamResult:{ status:'done', text:'결론' },
    entries:[{ kind:'assistant', decisionId:'abc', text:'위임', id:'a' }] } as unknown as SessionView
  const record: Job = { ...root, prompt:'조사', status:'done', team:{ ...root.team!, decisionId:'abc', board:{ ...board, inspect:true } } }
  const done = { ...job,status:'done' as const, role:'build', sessionId:'w' }
  const views = { worker:{ sessionId:'w', pending:[] } as unknown as SessionView }
  expect(sidebarTeam(leader,[record,done],views)).toMatchObject([{ title:'헤비 워커 · 검색 API',state:'idle' }])
  expect(sidebarTeam(leader,[record,{ ...done,sessionId:'elsewhere' }],views)).toEqual([])
  const result = teamRail(leader,[record,job,done])
  expect(result?.state).toBe('idle')
  expect(result?.summary).toMatchObject({ goal:'조사', todoTotal:3, todoDone:1 })
  expect(result?.summary.todos.at(-1)?.content).toContain('교차 검토')
  const next = { ...leader, teamResult:undefined }
  expect(teamRail(next,[record,job])).toBe(next)
  expect(teamRail(leader,[{ ...record,team:{ ...record.team!, decisionId:'earlier' } }])).toBe(leader)
})

test('리드와 담당자의 DeepSeek 모델 표시는 원래 식별자를 바꾸지 않는다', () => {
  const leader = {...root,agent:'deepseek',model:'["provider","flash"]'}
  const worker = {...job,agent:'deepseek',usedModel:'["provider","pro"]'}
  const html = renderToStaticMarkup(<LeadBoard root={leader} jobs={[leader,worker]} views={{ worker:{} as SessionView }} open={vi.fn()} inline />)
  expect(html).toContain('provider / flash')
  expect(html).toContain('provider / pro')
  expect(html).not.toContain('[&quot;provider')
  expect(worker.usedModel).toBe('["provider","pro"]')
})

test('작업 범위가 루트일 때 프로젝트 전체로 쓰고 검토자의 재검증을 구현자 재수정과 구분한다',()=>{
  const leader = { ...root,team:{...root.team!,board:{...board,tasks:board.tasks.map(t=>({...t,scope:['.']}))}} }
  const reviewer = { ...job,role:'review',roleName:'리뷰어',step:{stage:'review' as const,round:1} }
  const jobs = [leader,reviewer]
  const views = { worker:{pending:[]} as unknown as SessionView }
  const html = renderToStaticMarkup(<LeadBoard root={leader} jobs={jobs} views={views} open={vi.fn()} inline />)
  expect(html).toContain('프로젝트 전체')
  expect(sidebarTeam({ ...identity,key:'lead',teamId:'A' } as SessionView,jobs,views)[0].title).toBe('리뷰어 · 재검증 1회')
})
