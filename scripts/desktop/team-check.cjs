// 일반 입력창 → 실 IPC 검증 → 리드와 하위 CLI → 원래 대화의 작업판 및 승인 카드
const { ipcMain } = require('electron')
const assert = require('node:assert/strict')
const { tmpdir } = require('node:os')
const { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { pathToFileURL } = require('node:url')

module.exports = async function check({ home, win, js, until }) {
  const { Desk, SessionManager, acpSdk, createSessionIndex, registerIpc, registerDesk, recentJobs } = await import(pathToFileURL(join(home, 'main/main-entry.js')).href)
  // 저장소의 release/는 Git이 무시하므로, 테스트 변경을 검토할 프로젝트는 임시 경로에 따로 둔다.
  const dir = mkdtempSync(join(tmpdir(), 'wwg-desktop-project-'))
  const defs = { id: 'fake', name: '로컬 CLI', command: process.env.WWG_QA_NODE, args: [resolve('src/main/fixtures/fake-acp.mjs'), '', 'team', 'native'] }
  const fake = acpSdk(defs, createSessionIndex(join(home, 'team-index.json')))
  const views = {}
  let desk, key, pending, closed = false, archived = false, openedArchive = 0
  const display = () => {
    if (pending || !key || closed) return
    pending = setTimeout(() => {
      pending = null
      if (closed) return
      const rows = archived ? recentJobs(desk.jobs,0) : { jobs:desk.jobs }
      win.webContents.send('test-team', { key, views, desk: { ...rows, active: desk.active, roles: desk.roles, desktop: {} } })
    }, 12)
  }
  const emit = event => {
    if (event.type === 'opened') views[event.view.key] = event.view
    if (event.type === 'gone') delete views[event.key]
    desk?.observe(event)
    display()
  }
  const manager = new SessionManager({
    sdk: {}, agents: { fake }, env: { HOME: home }, emit,
    readGit: async () => ({ isRepo: false, branch: null, changes: [] }),
    turnEnded: (k, error) => desk.result(k, error),
    canDelegate: (v, parallel) => desk.canDelegate(v, parallel),
    delegate: (input, decision) => desk.collaborate({ type: 'team', ...input }, decision),
    cancelTeam: id => desk.cooperation.cancel(id),
  })
  desk = new Desk({ root: join(home, 'parallel'), manager, emit, agents: () => ['fake'], folders: () => [dir], notify: display })
  const channels = ['wwg:send','wwg:interrupt','wwg:answer','wwg:followup','wwg:setPermissionMode','wwg:teamHistory','wwg:openTeamMember']
  ipcMain.handle('wwg:cliModels', (_,cli,force) => {
    assert.equal(cli,defs.id)
    return manager.cliModels(cli,force)
  })
  registerIpc({ manager, agents: [defs], getWorkspaces: () => [dir], confirm: async () => false,
    handle: (channel, fn) => {
      if (channels.includes(channel)) ipcMain.handle(channel, (_, ...args) => fn(...args))
    },
  })
  registerDesk((channel,fn) => {
    if (channel === 'wwg:teamHistory') ipcMain.handle(channel, (_,id) => {
      openedArchive++
      return fn(id)
    })
    if (channel === 'wwg:openTeamMember') ipcMain.handle(channel, async (_,id) => {
      const member = await fn(id)
      views[member.key] = member
      display()
      return member
    })
  },desk,{},() => win)
  const wait = (expr, reason) => until(() => js(expr), reason)
  const type = async text => {
    await wait('!!document.querySelector(".composer textarea:not(:disabled)")', '메시지 입력란')
    await js(`(() => {
      const box = document.querySelector('.composer textarea')
      box.focus()
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, ${JSON.stringify(text)})
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
    await wait('!!document.querySelector(".composer-send:not(:disabled)")', '전송 단추')
    await js(`document.querySelector('.composer textarea').dispatchEvent(new KeyboardEvent('keydown', { key:'Enter', bubbles:true, cancelable:true }))`)
  }
  const capture = async name => {
    await js('new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(() => ok(true))))')
    await delay(160)
    const overflow = await js(`[...document.querySelectorAll('.thread,.lead-inline,.lead-task,.lead-members,.task-actions,.composer,.lead-requests')].filter(e => e.scrollWidth > e.clientWidth + 2).map(e => [e.className, e.scrollWidth, e.clientWidth])`)
    assert.deepEqual(overflow, [], '가로로 넘침 ' + JSON.stringify(overflow))
    assert(!await js('document.body.textContent.includes("WWG_TEAM_") || document.body.textContent.includes(\'{"tasks":[\')'))
    if (!process.argv.includes('--screenshots')) return
    const shots = resolve('release/desktop-screenshots')
    mkdirSync(shots, { recursive: true })
    writeFileSync(join(shots, name + '.png'), (await win.webContents.capturePage()).toPNG())
  }
  try {
    win.setContentSize(860, 900)
    const view = await manager.open(dir, null, 'fake')
    views[key = view.key] = view
    display()
    await wait('document.querySelector(".team-mode select")?.value === "auto"', '기본 AI 자동')
    await type('요약 기능을 설명해 줘')
    await wait('document.body.textContent.includes("바로 답변 · 요약 기능")', '추가 호출 없는 일반 답변')
    assert.equal(desk.jobs.length, 0)
    await type('요약 로직과 화면을 함께 고쳐 줘 · 승인 분담')
    await wait('document.querySelector(".lead-requests [data-answer=approve]") !== null', '대화 안에 하위 에이전트 승인 표시')
    await wait('document.querySelector(".lead-inline")?.textContent.includes("출력 24 토큰")', '담당자별 사용 토큰')
    assert.equal(await js('document.querySelectorAll(".lead-members .lead-task").length'), 4)
    assert.equal(await js('document.querySelector(".lead-requests > strong").textContent'), '#1 로직 · 워커 · 로컬 CLI')
    assert(!await js('document.querySelector(".lead-board").textContent.includes("fake")'))
    await wait('document.querySelector(".team-output")?.textContent.includes("담당자 출력 24 토큰")', '현재 팀의 출력량 합계')
    await capture('team-live')
    win.setContentSize(1080, 870)
    await js('document.querySelector(".lead-inline .lead-task").click()')
    await wait('!!document.querySelector(".subagent-panel [data-answer=approve]")', '담당자 세션 옆에서 열기')
    assert.equal(await js('[...document.querySelectorAll("[data-answer=approve]")].filter(b => b.getClientRects().length).length'), 1)
    await capture('team-panel')
    await js(`(() => {
      const mode = document.querySelector('.subagent-panel .member-permission select')
      mode.value = 'autoApprove'
      mode.dispatchEvent(new Event('change', { bubbles:true }))
    })()`)
    await wait('document.querySelector(".subagent-panel .member-permission select")?.value === "autoApprove"', '진행 중인 담당자 권한 변경')
    const worker = Object.values(views).find(v => v.pending.length)
    assert.equal(worker.permissionMode, 'autoApprove')
    assert.notEqual(view.permissionMode, 'autoApprove')
    assert.equal(worker.pending.length, 1, '이미 표시된 카드가 자동으로 사라짐')
    await js('document.querySelector(".subagent-panel-head .icon-button").click()')
    await wait('!document.querySelector(".subagent-panel [data-answer=approve]")', '담당자 화면 닫기')
    win.setContentSize(430, 720)
    await capture('team-narrow')
    await type('다음 질문입니다')
    await wait('document.querySelector(".followup-preview")?.textContent === "다음 질문입니다"', '팀 진행 중 대기열 추가')
    await type('호출을 글로 출력')
    await type('오류 뒤의 질문입니다')
    await wait('document.querySelectorAll(".followup-preview").length === 3', '승인 전에 후속 질문 세 건 보관')
    await capture('team-queue')
    assert(!await js('document.body.textContent.includes("바로 답변 · 다음 질문")'))
    await js('document.querySelector(".lead-requests [data-answer=approve]").click()')
    await wait('!!document.querySelector(".lead-recap") && document.body.textContent.includes("팀 결과 정리 완료")', '원래 대화에서 결과 확인')
    await wait('document.body.textContent.includes("바로 답변 · 다음 질문입니다")', '팀 완료 후 후속 요청 전송')
    await wait('document.body.textContent.includes("바로 답변 · 오류 뒤의 질문입니다") && !document.querySelector(".followup-list")', '응답 오류 뒤 자동으로 다음 질문 전송')
    assert.deepEqual(view.entries.filter(e => e.kind === 'user').slice(-3).map(e => e.text), ['다음 질문입니다','호출을 글로 출력','오류 뒤의 질문입니다'])
    assert.equal(view.entries.filter(e => e.kind === 'error').length, 1)
    assert.equal(desk.jobs.find(j => j.team).team.outcome, 'pass')
    assert.equal(readFileSync(join(dir, 'core.txt'), 'utf8').trim(), 'real core change')
    assert(await js('document.querySelector(".lead-recap").textContent.includes("담당자 출력 96 토큰")'))
    await capture('team-complete')
    await js('document.querySelector(".lead-recap").click()')
    await wait('document.querySelector(".lead-board")?.textContent.includes("통과")', '완료 작업 펼치기')
    await wait('document.querySelector(".lead-total")?.textContent === "담당자 출력 96 토큰"', '완료된 네 담당자의 출력량 합계')
    await js('document.querySelector(".lead-recap").click()')
    win.setContentSize(930, 780)
    archived = true
    manager.unloadWorkers([worker.key])
    assert(!views[worker.key])
    display()
    await delay(100)
    assert.equal(openedArchive,0)
    assert(await js('document.querySelector(".lead-recap").textContent.includes("담당자 출력 96 토큰")'))
    await js('document.querySelector(".lead-recap").click()')
    await wait('document.querySelector(".lead-board")?.textContent.includes("통과")', '과거 담당 작업만 다시 조회')
    assert.equal(openedArchive,1)
    assert.equal(await js('document.querySelector(".lead-total")?.textContent'),'담당자 출력 96 토큰')
    await js('[...document.querySelectorAll(".lead-assignments summary")].find(e => e.textContent === "담당자별 결과").click()')
    await wait('document.querySelector(".lead-assignments[open]")?.textContent.includes("개별 구현자의 의견")', '옛 작업의 답변 복원')
    assert(!await js('document.querySelector(".lead-assignments[open]").textContent.includes("WWG_VERDICT:")'))
    await js('document.querySelector(".lead-assignments[open]").scrollIntoView({block:"center"})')
    await capture('team-history')
    await js('document.querySelector(".lead-inline .lead-task").click()')
    await wait('document.querySelector(".subagent-panel")?.textContent.includes("개별 구현자의 의견")', '기록에서 정리된 담당자 원본 재연결')
    assert.equal(views[worker.sessionId].sessionId,worker.sessionId)
    assert.equal(views[worker.sessionId].agent,'fake')
    await until(() => views[worker.sessionId].health.connection === 'standby', '기록 조회 후 CLI 종료')
    await js('document.querySelector(\'.subagent-panel [aria-label="하위 에이전트 패널 닫기"]\').click()')
    await js('document.querySelector(".lead-recap").click()')
    archived = false
    display()
    await type('현재 동작과 화면을 수정 없이 비교해 줘 · 쓰기 요청 조사 분담')
    await wait('[...document.querySelectorAll(".lead-recap")].some(b => b.textContent.includes("조사·교차 검토 완료"))', '조사 결과 요약')
    await js('[...document.querySelectorAll(".lead-recap")].at(-1).click()')
    await wait('document.querySelector(".lead-board")?.textContent.includes("조사 전용")', '조사 전용 작업판')
    assert(!await js('/테스트|재수정|구현/.test(document.querySelector(".lead-board").textContent)'))
    assert.equal(readFileSync(join(dir, 'core.txt'), 'utf8').trim(), 'real core change')
    await capture('team-inspect')
    await js(`(() => {
      const menu = document.querySelector('.team-mode select')
      menu.value = 'solo'
      menu.dispatchEvent(new Event('change', { bubbles:true }))
    })()`)
    await type('한 번 더 분담')
    await wait('document.body.textContent.includes("직접 처리 · 한 번 더 분담")', '단독 모드가 인계 지시를 보내지 않음')
    assert.equal(desk.jobs.filter(j => j.team).length, 2)
    assert.equal(await js('localStorage.getItem("wwg.teamAuto")'), 'false')
    await js('document.querySelector(".team-mode button").click()')
    await wait('!!document.querySelector(".team-routes")', '선택 설정 열기')
    await capture('team-options')
    await js('document.querySelector(".team-routes .team-route").click()')
    await wait('!!document.querySelector(".team-routes .team-plan-role input")','담당자 이름 바꾸기')
    const setName = value => js(`(() => {
      const field = document.querySelector(".team-routes .team-plan-role input")
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,${JSON.stringify(value)})
      field.dispatchEvent(new Event("input",{bubbles:true}))
    })()`)
    await setName('실행 담당')
    await wait('JSON.parse(localStorage.getItem("wwg.teamRoutes"))?.build.name === "실행 담당"','역할 이름 저장')
    await setName('')
    await wait('!!document.querySelector(".team-routes [role=alert]")','비어 있는 역할은 저장하지 않음')
    assert.equal(await js('JSON.parse(localStorage.getItem("wwg.teamRoutes")).build.name'),'실행 담당')
    await js('document.querySelector(".team-mode button").click()')
    await wait('!document.querySelector(".team-routes")','팀 설정 닫기')
    await js(`(() => {
      const menu = document.querySelector('.team-mode select')
      menu.value = 'auto'
      menu.dispatchEvent(new Event('change',{ bubbles:true }))
    })()`)
    await type('저장한 역할로 두 파일 분담')
    await wait('document.querySelectorAll(".lead-recap").length === 3','설정 편집 후 자동 분담')
    const recent = desk.jobs.find(j => j.team)
    assert.equal(recent.team.outcome,'pass')
    assert(desk.jobs.some(j => j.group === recent.id && j.step && j.roleName === '실행 담당'))
    console.log('역할 설정 전송 검증 통과 · 빈 이름 저장 방지, 자동 전송, 완료와 과거 카드의 출력 합계')
    console.log('일반 전송 자동 협업 통과 · 직접 답변, 역할별 사용량, 작업판, 하위 세션, 승인, 검증, 최종 보고, 지난 협업 상세 조회 및 원본 재연결, 읽기 전용 조사, 단독 전환')
  } finally {
    closed = true
    clearTimeout(pending)
    ipcMain.removeHandler('wwg:cliModels')
    for (const channel of channels) ipcMain.removeHandler(channel)
    for (const job of desk.jobs) if (job.team) await desk.cooperation.cancel(job.id)
    await manager.closeAll()
    rmSync(dir, { recursive: true, force: true })
  }
}
