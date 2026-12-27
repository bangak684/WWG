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
  const wait = async (source,why,timeout = 9000) => {
    const until = Date.now()+timeout
    while (!await js(source)) {
      if (Date.now() >= until) throw Error('시간 초과 · '+why)
      await delay(40)
    }
  }
  const click = selector => js('document.querySelector(' + JSON.stringify(selector) + ').click()')
  const key = (code,key,fields = {}) => js('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",'+
    JSON.stringify({key,code,bubbles:true,cancelable:true,...fields})+'))')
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
    const overflow = await js('[...document.querySelectorAll(".lead-inline,.lead-members,.lead-task,.lead-requests,.composer,.task-actions,.app,.subagent-panel,.subagent-panel-body,.subagent-panel-head,.subagent-panel-foot,.subagent-row,.subagents,.card,.child-history,.inbox,.picture-view,.picture-view header")].filter(e => e.scrollWidth > e.clientWidth + 2).map(e => e.className)')
    assert.deepEqual(overflow,[])
    assert(!await js('/WWG_TEAM_|wwg_ticket|<wwg-library>/.test(document.body.innerText)'))
    if (!process.argv.includes('--screenshots')) return
    const folder = process.env.WWG_QA_SHOTS ?? resolve('release/desktop-screenshots')
    mkdirSync(folder,{ recursive:true })
    const capture = await win.webContents.capturePage()
    const png = capture.resize({width:win.getContentSize()[0]}).toPNG()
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
    await wait('document.querySelectorAll(".rail .subagents .subagent-row").length === 2','오른쪽 요약의 두 담당자')
    assert.equal(await js('document.querySelectorAll(".lead-board").length'),1)
    assert.equal(await js('document.querySelectorAll(".folder-project .row").length'),1)
    assert.equal(await js('document.querySelectorAll(".folder-waiting .row").length'),1)
    assert.equal(await js('document.querySelectorAll(".list .row").length'),2)
    assert.equal(await js('new Set([...document.querySelectorAll(".list .row-title")].map(el=>el.textContent)).size'),1)
    await wait('!!document.querySelector(".rail-state-requires_action") && !!document.querySelector(".session-tab .dot-requires_action")','상위 탭과 요약에 하위 승인 반영')
    await wait('!!document.querySelector(".rail [data-section=subagents][open] .subagent-requires_action button")','승인 담당자 바로 열기')
    const tabFocus = diff => `(() => {
      const tab = document.querySelector('.rail-tabs [aria-selected=true]')
      const panel = document.getElementById(tab?.getAttribute('aria-controls'))
      return tab === document.activeElement && tab.tabIndex === 0 && panel && !panel.hidden &&
        panel.getAttribute('aria-labelledby') === tab.id && panel.classList.contains('rail-diff') === ${diff}
    })()`
    await js('document.querySelector(".rail-tabs [aria-selected=true]").focus()')
    for (const [code,diff] of [['ArrowRight',true],['ArrowLeft',false],['End',true],['Home',false]]) {
      await key(code,code)
      await wait(tabFocus(diff),'요약·Diff 키보드 이동과 패널 연결 ' + code)
    }
    assert(await js('[...document.querySelectorAll(".subagent-row .dot")].every(dot => dot.offsetWidth >= 7 && dot.offsetHeight === dot.offsetWidth)'))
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
    await js('document.querySelector(".rail .subagent-requires_action .subagent-row").focus()')
    await click('.rail .subagent-requires_action .subagent-row')
    await wait('!!document.querySelector(".subagent-panel [data-answer=approve]")','실제 앱의 담당자 패널')
    await shot('panel')
    assert(await js('document.querySelector(".rail").hidden'))
    assert(await js('document.querySelector(".subagent-panel-title h2").getBoundingClientRect().right < document.querySelector(".subagent-panel-head .quiet").getBoundingClientRect().left'))
    assert(await js('document.querySelector(".chat").offsetWidth >= 550'))
    await wait('document.activeElement.matches(".subagent-panel [data-request]")','패널을 열면 승인 카드에 초점')
    assert.equal(await js('[...document.querySelectorAll("[data-answer=approve]")].filter(b=>b.getClientRects().length).length'),1,'한 요청에 보이는 승인 카드 하나')
    await key('Escape','Escape')
    await wait('document.activeElement.matches(".rail .subagent-requires_action .subagent-row")','Esc로 패널을 닫으면 요약으로 초점 복귀')
    win.setContentSize(960,620)
    await key('KeyJ','j',{metaKey:true})
    await wait('document.activeElement.matches(".subagent-panel [data-request]")','⌘J로 승인 담당자 열기')
    await shot('panel-narrow')
    await key('Enter','Enter',{metaKey:true,repeat:true})
    assert(await js('!!document.querySelector(".subagent-panel [data-answer=approve]:enabled")'),'키 반복으로 승인하지 않음')
    await key('Enter','Enter',{metaKey:true})
    win.setContentSize(width,height)
    await wait('!!document.querySelector(".lead-recap") && document.body.innerText.includes("팀 결과 정리 완료")','메인 대화에 최종 결론')
    if (await js('!!document.querySelector(".subagent-panel-head .icon-button")')) await click('.subagent-panel-head .icon-button')
    const recap = await js('document.querySelector(".lead-recap").innerText')
    assert.match(recap,/검토·테스트 통과/)
    assert.match(recap,/담당자 출력 96 토큰/)
    await wait('document.querySelectorAll(".rail .subagent-row").length === 4 && document.querySelectorAll(".list .row").length === 1','활동 해제, 완료한 담당자는 요약에만 표시')
    await wait('!!document.querySelector(".session-tab .dot-idle") && !!document.querySelector(".rail-state-idle")','마지막 담당자 종료 후 상위 탭과 요약 활동 해제')
    await click('.rail .subagent-row')
    await wait('!!document.querySelector(".subagent-panel textarea")','완료한 담당자에게 추가 지시 입력 가능')
    await js(`(() => {
      const field = document.querySelector('.subagent-panel textarea')
      field.focus()
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,'작성 중인 하위 지시')
      field.dispatchEvent(new Event('input',{bubbles:true}))
    })()`)
    await key('Enter','Enter',{isComposing:true})
    await key('Enter','Enter',{repeat:true})
    await key('Escape','Escape')
    await wait('!document.querySelector(".subagent-panel")','하위 초안을 작성하고 닫기')
    await click('.rail .subagent-row')
    await wait('document.querySelector(".subagent-panel textarea")?.value === "작성 중인 하위 지시"','패널을 다시 열어 하위 초안 복원')
    await js(`(() => {
      const field = document.querySelector('.subagent-panel textarea')
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,'')
      field.dispatchEvent(new Event('input',{bubbles:true}))
    })()`)
    await click('.subagent-panel-head .icon-button')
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
    await wait('document.querySelector(".thread .picture-card img")?.naturalWidth === 44','보낸 이미지가 대화 안에 표시')
    await click('.thread .picture-card')
    await wait('document.querySelector(".picture-view[open] img")?.naturalHeight === 36','확대 화면에서 원본 디코딩')
    await click('.picture-view [aria-label=확대]')
    await wait('document.querySelector(".picture-view img").width === 55','이미지 125% 확대')
    await key('Digit0','0')
    await wait('document.querySelector(".picture-view img").width === 44','이미지 맞춤 복원')
    await shot('image')
    await click('.picture-view [aria-label=닫기]')
    await wait('!document.querySelector(".picture-view")','이미지 닫기')
    assert.equal(await js('document.querySelectorAll(".list .row").length'),1)
    await click('.list .find')
    await wait('document.querySelectorAll(".palette [role=option]").length === 1','전체 검색에 상위만 표시')
    await js('document.querySelector(".palette").close()')
    await wait('!document.querySelector(".palette")','검색 닫기')
    await click('.list .desk-open')
    await wait('!!document.querySelector(".inbox[open] nav button:last-child")','작업함')
    await click('.inbox nav button:last-child')
    await wait('document.querySelectorAll(".child-history li").length === 4','하위 기록에만 이전 담당자 4명 표시')
    await shot('children')
    await click('.child-history li .icon-button')
    await wait('!!document.querySelector(".sheet[open] .form-actions")','하위 기록 관리 열기')
    assert.equal(await js('document.querySelectorAll("dialog[open] .role-toggle, dialog[open] .form-actions [title*=고정]").length'),0)
    await js('document.querySelector(".sheet[open] .form-actions").closest("dialog").close()')
    await wait('!document.querySelector(".sheet[open] .form-actions") && !!document.querySelector(".inbox[open]")','하위 기록으로 복귀')
    await click('.inbox header [aria-label=닫기]')
    await wait('!document.querySelector(".inbox")','작업함 닫기')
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
        await wait('!!document.querySelector(".team-mode") && !document.querySelector(".lead-requests") && document.querySelectorAll(".rail .subagent-row").length === 4 && document.querySelectorAll(".list .row").length === 1','반복 중 검사 종료 ' + (i+1))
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
        // 메모리에서 내려간 세션도 작업함에만 남아야 한다. 키보드로 추가한 기록까지 확인한다.
        const known = await js('window.wwg.sessions('+JSON.stringify(dir)+').then(rows=>rows.filter(row=>row.subagent).length)')
        assert(known >= 60,'대량 위임 후 원본 기록이 부족함 · '+known)
        await click('.list .desk-open')
        await wait('!!document.querySelector(".inbox nav button:last-child")','반복 후 작업함 열기')
        await click('.inbox nav button:last-child')
        await wait('document.querySelectorAll(".child-history li").length === 30','하위 기록 30개씩 표시')
        await wait('document.querySelector(".inbox nav button:last-child").textContent.endsWith("· '+known+'")','원본 기록 수와 작업함의 수 일치')
        await js('document.querySelector(".child-history + button").focus()')
        await click('.child-history + button')
        await wait('document.querySelectorAll(".child-history li").length === 60','하위 기록 다음 페이지 열기')
        await wait('document.activeElement.matches(".child-history li:nth-child(31) > button:first-child")','추가한 첫 기록으로 키보드 초점 이동')
        await shot('many-children')
        await js(`(() => {
          const field = document.querySelector('.inbox input[type=search]')
          field.focus()
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'PROJECT 로컬'.normalize('NFD'))
          field.dispatchEvent(new Event('input',{bubbles:true}))
        })()`)
        await wait('document.querySelectorAll(".child-history li").length === 30 && document.querySelector(".child-history li").ariaSetSize === "'+known+'"','대소문자와 한글 정규화를 적용한 전체 하위 기록 필터')
        assert(await js('document.activeElement.matches(".inbox input[type=search]")'),'하위 기록 필터 사용 중 초점 유지')
        await shot('history-filter')
        await click('.inbox header [aria-label=닫기]')
        await wait('!document.querySelector(".inbox")','대량 기록 작업함 닫기')
        assert.equal(await js('document.querySelectorAll(".list .row").length'),1)
        assert.equal(await js('document.querySelectorAll(".rail .active-row").length'),0)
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
    if (!repeats) await require('./subagent-check.cjs').verify({win,js,wait,click,key,type,shot,trace})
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
  win.show = () => {}
  win.webContents.setBackgroundThrottling(false)
  win.webContents.once('did-finish-load',()=>verify(win).then(()=>app.exit(0),fail))
})
import(pathToFileURL(join(asar,'out/main/index.js')).href).catch(fail)
setTimeout(()=>fail(new Error('패키지 검사 시간 초과')),48000+repeats*12000+(process.argv.includes('--real-expiry') ? 320000 : 0))
