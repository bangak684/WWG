const assert = require('node:assert/strict')
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { pathToFileURL } = require('node:url')
const { app, dialog, session, safeStorage } = require('electron')

const { WWG_QA_TMP:root, WWG_QA_NODE:node, WWG_QA_ASAR:asar } = process.env
assert(root && node && asar && process.env.HOME === join(root,'home'))
const repeats = Number(process.env.WWG_QA_REPEATS ?? 0)
const dir = join(root,'project')
const profile = join(root,'profile')
const trace = join(root,'trace.jsonl')
const harness = process.argv.includes('--harness') ? require('./harness-check.cjs') : null
const setup = (file,data) => writeFileSync(join(profile,file),JSON.stringify(data))
app.setPath('home',process.env.HOME)
app.setPath('userData',profile)
app.setPath('sessionData',join(root,'cache'))
app.commandLine.appendSwitch('use-mock-keychain')
// 개인 환경의 기본 설정에서는 자동 배정과 파일 체크포인트에도 암호화 키가 필요 없다.
const storageCalls = []
for (const name of ['isAsyncEncryptionAvailable','encryptStringAsync','decryptStringAsync']) {
  Object.defineProperty(safeStorage,name,{ value:async () => {
    storageCalls.push(name)
    throw Error('개인 환경 검사에서 예기치 않은 키체인 접근')
  } })
}
app.dock?.hide()
setup('workspaces.json',{ dirs:[dir] })
setup('multi.json',{ notify:'off',groups:true,sleepMode:'off',fileCheckpoints:true,worktree:false,archiveDays:null })
setup('agents.json',{
  enabled:{ codex:true },
  hidden:['claude','muse','omp','hermes','antigravity','opencode','deepseek','copilot','pi'],
  agents:[{ id:'codex',name:'로컬 테스트 CLI',command:node,args:[resolve('src/main/fixtures/fake-acp.mjs'),trace,'team','native','packaged'] }],
})
dialog.showMessageBox = async () => ({ response:1,checkboxChecked:false })
harness?.setup({root,setup,node,trace})
const external = address => !['127.0.0.1','localhost','[::1]'].includes(new URL(address).hostname)
const localFetch = globalThis.fetch
globalThis.fetch = (resource,options) => external(resource.url ?? resource)
  ? Promise.reject(new Error('검사 중에는 외부 서버를 사용하지 않습니다.'))
  : localFetch(resource,options)
app.whenReady().then(() => session.defaultSession.webRequest.onBeforeRequest(
  { urls:['http://*/*','https://*/*'] },(request,done) => done({ cancel:external(request.url) }),
))

async function verify(win) {
  const js = source => win.webContents.executeJavaScript(source)
  const wait = async (source,why) => {
    const until = Date.now()+9000
    while (!await js(source)) {
      if (Date.now() >= until) throw Error('시간 초과 · '+why)
      await delay(40)
    }
  }
  const click = selector => js('document.querySelector(' + JSON.stringify(selector) + ').click()')
  const type = async text => {
    await wait('document.querySelector(".composer textarea:not(:disabled)") !== null','일반 입력란')
    await js('(() => { const box = document.querySelector(".composer textarea"); box.focus();' +
      'Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(box,' + JSON.stringify(text)+ ');' +
      'box.dispatchEvent(new Event("input",{bubbles:true})) })()')
    await wait('document.querySelector(".composer-send:not(:disabled)") !== null','메시지 전송 가능')
    await js('document.querySelector(".composer textarea").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}))')
  }
  const shot = async name => {
    await delay(220)
    const overflow = await js('[...document.querySelectorAll(".lead-inline,.lead-members,.lead-task,.lead-requests,.composer,.task-actions")].filter(e => e.scrollWidth > e.clientWidth + 2).map(e => e.className)')
    assert.deepEqual(overflow,[])
    assert(!await js('/WWG_TEAM_|wwg_ticket|<wwg-library>/.test(document.body.innerText)'))
    if (!process.argv.includes('--screenshots')) return
    const folder = resolve('release/desktop-screenshots')
    mkdirSync(folder,{ recursive:true })
    const capture = await win.webContents.capturePage()
    const png = (harness ? capture.resize({width:win.getContentSize()[0]}) : capture).toPNG()
    assert(png.length > 10000)
    writeFileSync(join(folder,'packaged-'+name+'.png'),png)
  }
  try {
    await wait('document.body.innerText.includes("project") && typeof window.wwg?.send === "function"','프로젝트와 프리로드')
    if (harness) return await harness.verify({win,js,wait,click,shot,trace})
    const agents = await js('window.wwg.agents()')
    assert.deepEqual(agents.map(a => a.id),['codex'])
    assert.equal(agents[0].name,'로컬 테스트 CLI')
    await js('document.dispatchEvent(new KeyboardEvent("keydown",{key:"n",code:"KeyN",metaKey:true,bubbles:true,cancelable:true}))')
    await wait('document.querySelector(".team-mode select")?.value === "auto"','기본 AI 자동')
    await wait('document.querySelector(".rail [data-section=subagents]")?.open === false','직접 위임 폼은 기본으로 접힘')
    await type('안녕하세요!')
    await wait('document.body.innerText.includes("직접 처리 · 안녕하세요!")','일반 응답')
    assert.equal(await js('document.querySelectorAll(".lead-inline").length'),0)
    const goal = '검색 결과를 최신 글부터 정렬하고 목록 화면에도 반영해 줘. 테스트까지 해 줘.'
    await type(goal)
    await wait('!!document.querySelector(".lead-requests [data-answer=approve]")','일반 전송으로 분담과 승인')
    await wait('document.querySelector(".lead-inline .lead-progress")?.innerText.includes("1 / 2")','다른 담당자 완료')
    assert.match(await js('document.querySelector(".lead-inline").innerText'),/검색 정렬/)
    await wait('document.querySelector(".rail .goal")?.innerText === '+JSON.stringify(goal),'현재 요청이 요약의 목표')
    await wait('document.querySelectorAll(".folder-subagents .row").length === 2','같은 작업의 두 담당자')
    assert.equal(await js('document.querySelectorAll(".lead-board").length'),1)
    assert.equal(await js('document.querySelectorAll(".list .row").length'),3)
    const approvalVisible = '(() => { const box = document.querySelector(".thread"); const rect = box.getBoundingClientRect();' +
      'const action = box.querySelector("[data-answer=approve]").getBoundingClientRect(); return rect.top <= action.top && action.bottom <= rect.bottom })()'
    await wait(approvalVisible,'최신 대화에서 승인 버튼까지 자동 이동')
    await shot('live')
    await js('document.querySelector(".thread").scrollTop=0')
    await wait('document.querySelector(".to-bottom button")?.innerText.includes("승인 요청 보기")','위로 올리면 화면 밖 승인 표시')
    const [width,height] = win.getContentSize()
    win.setContentSize(width - 40, height - 16)
    await delay(200)
    assert.equal(await js('document.querySelector(".thread").scrollTop'),0)
    win.setContentSize(width,height)
    await delay(200)
    await click('.to-bottom button')
    await wait(approvalVisible,'승인 요청 보기로 이동')
    await js('document.querySelector(".thread").scrollTop = document.querySelector(".thread").scrollHeight')
    await click('.lead-inline .lead-task')
    await wait('!!document.querySelector(".subagent-panel [data-answer=approve]")','실제 앱의 담당자 패널')
    await shot('panel')
    assert(await js('document.querySelector(".rail").hidden'))
    assert(await js('document.querySelector(".subagent-panel-title h2").getBoundingClientRect().right < document.querySelector(".subagent-panel-head .quiet").getBoundingClientRect().left'))
    assert(await js('document.querySelector(".chat").offsetWidth >= 550'))
    await click('.subagent-panel [data-answer=approve]')
    await wait('!!document.querySelector(".lead-recap") && document.body.innerText.includes("팀 결과 정리 완료")','메인 대화에 최종 결론')
    if (await js('!!document.querySelector(".subagent-panel-head .icon-button")')) await click('.subagent-panel-head .icon-button')
    const recap = await js('document.querySelector(".lead-recap").innerText')
    assert.match(recap,/검토·테스트 통과/)
    assert.match(recap,/담당자 출력 96 토큰/)
    await wait('document.querySelectorAll(".folder-subagents .row").length === 4 && document.querySelectorAll(".list .row").length === 5','완료한 역할도 중복 없이 하위 목록 유지')
    await click('.lead-recap')
    await wait('document.querySelector(".rail .goal")?.innerText === '+JSON.stringify(goal),'완료 뒤 목표를 그대로 표시')
    const recapVisible = '(() => { const box = document.querySelector(".thread").getBoundingClientRect();' +
      'const head = document.querySelector(".lead-recap").getBoundingClientRect(); const card = document.querySelector(".lead-task").getBoundingClientRect();' +
      'return head.top >= box.top - 1 && card.bottom <= box.bottom })()'
    await wait(recapVisible,'완료 카드 펼친 뒤 제목과 첫 담당자 확인')
    await shot('done')
    assert(await js(recapVisible))
    assert.equal(await js('document.querySelectorAll(".lead-inline .lead-total").length'),1)
    await click('.lead-inline .lead-assignments summary')
    await wait('document.querySelector(".lead-inline details").open','담당자 요청 펼치기')
    await delay(200)
    assert(await js('document.querySelector(".lead-inline summary").getBoundingClientRect().top >= document.querySelector(".thread").getBoundingClientRect().top - 1'))
    for (const file of ['core','ui']) assert.equal(readFileSync(join(dir,file+'.txt'),'utf8').trim(),'real '+file+' change')
    // 패키지 안의 sharp와 실제 업로드 경로로도 깨진 파일과 이미지 대신 받은 HTML을 구분한다.
    const pictures = await js(`(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 44
      canvas.height = 36
      const context = canvas.getContext('2d')
      context.fillStyle = '#6546bd'
      context.fillRect(0,0,44,36)
      const bytes = Uint8Array.from(atob(canvas.toDataURL('image/png').split(',')[1]), c => c.charCodeAt(0))
      const api = window.wwg
      const valid = await api.importPicture(bytes,'file')
      const damaged = await api.importPicture(bytes.slice(0,28),'file')
      const page = await api.importPicture(new TextEncoder().encode('<!doctype html><html>Not an image</html>'),'file')
      const preview = new Image()
      preview.src = valid.data
      await preview.decode()
      const transfer = new DataTransfer()
      transfer.items.add(new File([bytes],'예제.png',{type:'image/png'}))
      const field = document.querySelector('.composer input[type=file]')
      field.files = transfer.files
      field.dispatchEvent(new Event('change',{bubbles:true}))
      return [preview.naturalWidth,preview.naturalHeight,damaged.problem,page.problem]
    })()`)
    assert.deepEqual(pictures,[44,36,'imageFormat','imagePage'])
    await wait('document.querySelector(".composer .draft-picture")?.naturalWidth === 44','첨부 이미지 미리 보기')
    await type('첨부 그림의 배경과 모양을 각각 확인해 줘.')
    await wait('document.body.innerText.includes("직접 처리 · 첨부 그림의 배경")','이미지는 현재 대화에서만 처리')
    await wait('document.querySelector(".folder-history")?.innerText.includes("4개")','직전 팀의 끝난 담당자 네 명을 폴더 안에 묶기')
    assert.equal(await js('document.querySelectorAll(".list .row").length'),1)
    await click('.folder-history')
    await wait('document.querySelectorAll(".list .row").length === 5','접힌 담당자 기록 열기')
    await click('.folder-history')
    await wait('document.querySelectorAll(".list .row").length === 1','접힌 기록이 검색 원본에 미치는 영향 없이 닫기')
    const rows = readFileSync(trace,'utf8').trim().split('\n').map(s => JSON.parse(s))
    const prompts = rows.filter(r => r.method === 'session/prompt').map(r => r.prompt)
    assert.equal(prompts.length,8)
    assert.deepEqual(rows.filter(r => r.images?.length).map(r => r.images),[['image/png']])
    assert.equal(prompts.at(-1),'첨부 그림의 배경과 모양을 각각 확인해 줘.')
    assert.equal(prompts.filter(p => p.includes('WWG_TEAM_')).length,1)
    assert(rows.some(r => r.mcpServers?.some(s => s.name?.startsWith('wwg_team_'))))
    if (repeats) {
      await js(`(async () => {
        const first = (await window.wwg.desk({type:'list'})).jobs.find(j=>j.step?.stage==='build' && j.step.taskId===1)
        window.qaWorkers = { first:first.key, removed:new Set() }
        window.wwg.onEvent(e => { if (e.type==='gone' && e.unloaded) window.qaWorkers.removed.add(e.key) })
      })()`)
      // 같은 질문을 계속해도 매번 다른 배정과 승인 요청, 해당 차례의 사용량이 연결돼야 한다.
      if (await js('!!document.querySelector(".lead-recap[aria-expanded=true]")')) await click('.lead-recap[aria-expanded=true]')
      for (let i=0; i<repeats; i++) {
        await type(goal)
        await wait('document.querySelectorAll(".lead-requests [data-answer=approve]").length === 1','반복 중 승인 ' + (i+1))
        await wait(approvalVisible,'반복 중 승인 위치 ' + (i+1))
        await click('.lead-requests [data-answer=approve]')
        await wait('!!document.querySelector(".team-mode") && !document.querySelector(".lead-requests") && document.querySelectorAll(".folder-subagents .row").length === 4','반복 중 검사 종료 ' + (i+1))
        await wait('document.querySelectorAll(".lead-recap").length && [...document.querySelectorAll(".lead-recap")].at(-1).innerText.includes("담당자 출력 96 토큰")','반복 중 마지막 출력량 ' + (i+1))
      }
      const counts = await js('window.wwg.desk({type:"list"}).then(d => [d.active,d.jobs.filter(j=>j.team && j.status==="done").length,d.earlier?.length??0])')
      assert.equal(counts[0],0)
      assert.equal(counts[1]+counts[2],repeats+1)
      if (repeats>=20) {
        assert(counts[2]>0)
        const released = await js('window.qaWorkers.removed.size')
        console.log('반복 직후 정리한 담당자',released)
        assert(released>0,'사용자가 쉬지 않고 계속 전송하는 동안에도 끝난 담당자를 정리해야 합니다.')
        await wait('window.qaWorkers.removed.has(window.qaWorkers.first)','처음 담당자의 원본 기록 확인 후 메모리 정리')
        await wait('window.qaWorkers.removed.size >= '+(4*(repeats+1)-16),'최근 담당자 16개 이내로 메모리 정리')
        assert.equal(await js('window.qaWorkers.removed.size'),4*(repeats+1)-16)
      }
      for (let n=0; n<10 && await js('!!document.querySelector(".thread-more")'); n++) {
        await click('.thread-more')
        await delay(90)
      }
      await wait('document.querySelectorAll(".lead-recap").length === '+(repeats+1),'접힌 과거 협업까지 모두 복원')
      await click('.lead-recap')
      await wait('!!document.querySelector(".lead-inline .lead-task:not(:disabled)")','과거 담당자 카드 연결')
      await click('.lead-inline .lead-task')
      await wait('document.querySelector(".subagent-panel")?.textContent.includes("개별 구현자의 의견")','최초 담당자 대화 다시 열기')
      await shot('history')
      const calls = readFileSync(trace,'utf8').trim().split('\n').map(s=>JSON.parse(s))
      assert.equal(calls.filter(r=>r.method==='session/prompt').length,8+repeats*6)
      if (repeats>=20) assert(calls.some(r=>r.method==='session/load'))
      console.log(JSON.stringify({ total:repeats+1,recent:counts[1],archived:counts[2],active:counts[0],restored:true }))
    }
    assert.deepEqual(storageCalls,[])
    console.log('패키지 검사 통과 · 키체인 호출 없음, 일반 Enter 전송, 직접 응답, 자동 분담, 앱 내 승인과 담당자 패널, 두 파일 확인, 독립 검토와 테스트, 96 토큰 합계, 이미지 디코딩과 단독 전달')
  } catch (err) {
    console.error('정리된 담당자 수',await js('window.qaWorkers?.removed.size'))
    console.error('검사 화면',await js('document.body.innerText.slice(-970)'))
    throw err
  }
}

const fail = error => { console.error(error); app.exit(1) }
app.once('browser-window-created',(_,win) => {
  win.hide()
  if (harness) win.show = () => {}
  win.webContents.setBackgroundThrottling(false)
  win.webContents.once('did-finish-load',()=>verify(win).then(()=>app.exit(0),fail))
})
import(pathToFileURL(join(asar,'out/main/index.js')).href).catch(fail)
setTimeout(()=>fail(new Error('패키지 검사 시간 초과')),48000+repeats*12000)
