// node scripts/desktop/package-run.mjs --source --harness [--screenshots] [--real-expiry]
// 가짜 실행 파일, 설정, 계정, 프로젝트는 모두 package-run이 만든 임시 홈 안에서만 사용한다.
const assert = require('node:assert/strict')
const { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } = require('node:fs')
const { delimiter, dirname, join, resolve } = require('node:path')
const { nativeTheme } = require('electron')

exports.setup = ({ root, setup, node, trace }) => {
  const home = join(root,'home')
  assert.equal(process.env.HOME, home)
  const file = (name, contents) => {
    const path = join(home, name)
    mkdirSync(dirname(path), {recursive:true})
    writeFileSync(path, contents, {mode:0o755})
    return path
  }
  const link = (src, dst) => {
    const path = join(home, dst)
    mkdirSync(dirname(path), {recursive:true})
    symlinkSync(src, path)
  }
  const runner = mode => '#!/bin/sh\nexec "' + node + '" "' + resolve('src/main/fixtures/fake-acp.mjs') + '" "' + trace + '" ' + mode + '\n'
  const blocked = '#!/bin/sh\nprintf "unexpected\\n" >> "' + trace + '.installer"\nexit 1\n'
  file('.local/bin/npx', runner('normal'))
  const malformed = runner('model-reply \'{"models":{"availableModels":"qa-corrupt-details"}}\'')
  file('.local/bin/agy', '#!/bin/sh\nif [ -f "'+trace+'.corrupt" ]; then\n'+malformed+'fi\n'+runner('normal'))
  file('.opencode/bin/opencode', runner('login'))
  // 인증은 잠시 유효하지만 모델 조회가 실패하는 하네스. 네트워크와 사용자 자격 증명은 사용하지 않는다.
  const claude = blocked.replace('printf ', 'if [ "$*" = "auth status" ]; then\n' +
    'exec "'+node+'" -e \'console.log(JSON.stringify({loggedIn:true,authMethod:"oauth",email:"qa-hidden@example.invalid",loginExpiresAt:new Date(Date.now()+5000).toISOString()}))\'\nfi\n' +
    'case "$*" in *--output-format*stream-json*) exit 1;; esac\nprintf ')
  link(file('.local/share/claude/versions/2.1.10',claude), '.local/bin/claude')
  const codex = '.codex/packages/standalone/releases/0.124.0'
  file(codex+'/codex-package.json',JSON.stringify({variant:'codex',entrypoint:'bin/codex',version:'0.124.0'}))
  const auth = blocked.replace('printf ', 'if [ "$*" = "login status" ]; then\n' +
    'echo checked >> "'+trace+'.auth"\n' +
    'if [ -f "'+trace+'.logout" ]; then echo "Not logged in" >&2; exit 1; fi\n' +
    'echo "Logged in using ChatGPT" >&2; exit 0; fi\nprintf ')
  link(file(codex+'/bin/codex',auth), '.local/bin/codex')
  const npm = '.npm-global/lib/node_modules/'
  file(npm+'@deepseek-ai/dsh/package.json', JSON.stringify({name:'@deepseek-ai/dsh',bin:{dsh:'lib/bin.js'},version:'0.3.0-rc.2'}))
  link(file(npm+'@deepseek-ai/dsh/lib/bin.js',runner('normal')), '.npm-global/bin/dsh')
  link(file(npm+'npm/bin/npm-cli.js',blocked), '.npm-global/bin/npm')
  // 일반 모델 조회를 잠깐 유지해 관리 화면을 다시 열지 않아도 작업 상태가 바뀌는지 확인한다.
  const command = file('.local/bin/wwg-local-code-review-agent-for-macos-arm64-preview-acp',runner('empty').replace('exec ', '/bin/sleep 4\nexec '))
  process.env.PATH = ['.local/bin','.npm-global/bin','.opencode/bin'].map(p=>join(home,p)).concat(['/bin','/usr/bin']).join(delimiter)
  setup('agents.json',{
    enabled:{runner:false,claude:true,codex:true,deepseek:true,opencode:true,antigravity:false},
    agents:[{id:'runner',name:'공용 실행기로 연동',command:'npx',args:['--no-install','qa-only']},
      {id:'extra',name:'로컬 코드 리뷰 · 사내 프로젝트용 테스트 하네스 (Apple Silicon)',command,args:['--acp','--setting='+'x'.repeat(150)]}],
  })
}

exports.verify = async ({win,js,wait,click,shot,trace}) => {
  const row = id => '.cli-entry[data-id="'+id+'"]'
  const find = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
  const ready = (selector,why) => wait('!!'+find(selector), why || selector)
  const visible = () => js('[...document.querySelectorAll(".cli-entry")].map(node=>node.dataset.id)')
  const count = scope => js('Number(' + find('.cli-summary [data-scope="'+scope+'"] strong') + '.textContent)')
  const narrow = async () => {
    const issues = await js(`(() => {
      const manager = document.querySelector('.cli-manager')
      const original = manager.style.width
      const failures = []
      for (const size of [320, 380, 420, 421, 500, 595, 596, 620]) {
        manager.style.width = size+'px'
        if (Math.abs(manager.clientWidth - size) > 2) failures.push([size,'width',manager.clientWidth])
        for (const el of manager.querySelectorAll('.cli-entry-main,.cli-row-actions,.cli-entry-body,.cli-filter,.cli-batch,.cli-batch-actions,.cli-item-actions,.cli-summary,.cli-code,.cli-tools,.cli-evidence,.cli-evidence dd,.cli-connection')) {
          if (el.scrollWidth > el.clientWidth+2) failures.push([size,el.className,el.clientWidth,el.scrollWidth])
        }
        for (const entry of manager.querySelectorAll('.cli-entry')) {
          const bounds = name => entry.querySelector(name).getBoundingClientRect()
          const a = bounds('.cli-connection'), b = bounds('.cli-row-actions')
          if (a.right > b.left+1 && a.bottom > b.top+1 && b.bottom > a.top+1) failures.push([size,entry.dataset.id,'overlap'])
        }
      }
      manager.style.width = original
      return failures
    })()`)
    assert.deepEqual(issues,[], '좁은 관리 화면 ' + JSON.stringify(issues.slice(0,10)))
  }
  const layout = async name => {
    await shot('harness-'+name)
    assert(await js('!!document.querySelector(".settings[open] .harness-page")'),name+' 하네스 관리창 표시')
    assert.equal(await js('document.querySelector(".settings[open]").scrollTop'),0,name+' 바깥 대화상자 위치 고정')
    assert(await js('document.querySelector(".harness-page").clientWidth >= Math.min(950, document.querySelector(".settings").clientWidth - (document.querySelector(".settings-nav") ? 300 : 62))'),name+' 관리 화면의 너비')
    const wide = await js('[...document.querySelectorAll(".settings-body,.settings-page,.cli-manager,.cli-views,.cli-entry-main,.cli-row-actions,.cli-entry-body,.cli-filter,.cli-batch,.cli-item-actions,.cli-option,.cli-summary,.cli-code,.cli-tools,.cli-activity,.cli-evidence,.cli-evidence dd,.cli-connection")].filter(e=>e.clientWidth && e.scrollWidth > e.clientWidth+2).map(e=>[e.className,e.clientWidth,e.scrollWidth])')
    assert.deepEqual(wide,[],name+' 가로 넘침 '+JSON.stringify(wide))
  }
  const input = (selector,value) => js('(() => { const el='+find(selector)+'; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,'+JSON.stringify(value)+'); el.dispatchEvent(new Event("input",{bubbles:true})) })()')
  const scope = name => js('(() => { const el='+find('.cli-filter select')+'; el.value='+JSON.stringify(name)+'; el.dispatchEvent(new Event("change",{bubbles:true})) })()')
  const check = async (id,state,dismiss=true) => {
    await ready(row(id)+' .cli-check-now:enabled')
    await click(row(id)+' .cli-check-now')
    await ready(row(id)+' .cli-connection[data-state="'+state+'"]',id+' '+state)
    await ready('.cli-report [aria-label="관리 결과 닫기"]')
    if (dismiss) await click('.cli-report [aria-label="관리 결과 닫기"]')
  }
  win.setContentSize(1280,820)
  nativeTheme.themeSource = 'light'
  await wait('document.documentElement.style.colorScheme === "light"','라이트 모드')
  await js('[...document.querySelectorAll(".list-nav button")].find(b=>b.innerText.includes("하네스 관리")).click()')
  await ready('.harness-center .cli-refresh:enabled','하네스 관리 열기')
  await layout('start')
  assert.equal(await count('all'),12)
  assert.equal(await count('installed'),6)
  assert.equal(await count('enabled'),5)
  assert.equal(await count('attention'),0)
  assert.equal(existsSync(trace),false,'목록을 열면 모델 조회를 시작하지 않음')
  await scope('runner')
  assert.deepEqual(await visible(),['runner'])
  await click(row('runner')+' .cli-expand')
  assert.match(await js(find(row('runner')+' .cli-evidence')+'.innerText'),/npx 실행기만 확인/)
  assert.equal(await js('!!'+find(row('runner')+' .cli-upgrade')),false)
  await scope('all')
  for (const [id,proof] of [['claude',/v2\.1\.10 · 설치 경로/],['deepseek',/v0\.3\.0-rc\.2 · 패키지 정보/],['extra',/버전 정보를 확인할 수 없습니다/]]) {
    await click(row(id)+' .cli-expand')
    assert.match(await js(find(row(id)+' .cli-evidence')+'.innerText'),proof)
    await click(row(id)+' .cli-expand')
  }
  await check('claude','failed',false)
  await ready(row('claude')+' [data-auth=authenticated]','모델 조회 실패와 본체 인증을 구분')
  await scope('authenticated')
  assert.deepEqual(await visible(),['claude'])
  assert.equal(await js('window.wwg.cliInventory().then(r=>/qa-hidden|loginExpiresAt|validUntil/.test(JSON.stringify(r)))'),false,
    '인증의 원 응답과 만료 시각을 화면에 전달하지 않음')
  await scope('failed')
  assert.deepEqual(await visible(),['claude'])
  await wait('!document.querySelector(".cli-entry, .cli-report")','실제 인증 기한에 따라 연결 실패 행과 결과 동시 만료',12000)
  await scope('authenticated')
  assert.deepEqual(await visible(),[])
  await scope('all')
  await ready(row('claude')+' .cli-connection[data-state=unchecked]','인증 조기 만료 뒤 다시 확인 가능')
  await check('codex','connected')
  await ready(row('codex')+' [data-auth=authenticated]','Codex 본체 인증 상태')
  await check('antigravity','connected')
  await ready(row('antigravity')+' [data-auth=unknown]','모델 목록과 인증 상태를 분리')
  await check('opencode','login')
  await scope('authenticated')
  assert.deepEqual(await visible(),['codex'])
  await scope('unverified')
  assert.deepEqual(await visible(),['antigravity'])
  await scope('all')
  await ready(row('codex')+' .cli-connection[data-state=connected]')
  assert.equal(await count('attention'),1)
  await js('void (window.qaProbe = window.wwg.cliModels("extra",true))')
  await ready(row('extra')+' .cli-check-now:disabled','작업 중 하네스 자동 감지')
  assert.equal(await count('busy'),1)
  await layout('overview')
  assert(await js('Array.from(document.querySelectorAll(".cli-lines code")).every(c=>c.scrollWidth <= c.clientWidth+1)'), '버전이 잘리지 않음')
  await click('.cli-summary [data-scope=busy]')
  assert.deepEqual(await visible(),['extra'])
  await js('window.qaProbe')
  await wait(find('.cli-summary [data-scope=busy] strong')+'.textContent === "0"','작업 종료 자동 반영')
  await click('.cli-summary [data-scope=all]')
  await ready(row('extra')+' .cli-check-now:enabled')
  await click('.cli-summary [data-scope=attention]')
  assert.deepEqual(await visible(),['opencode'])
  await click('.cli-summary [data-scope=all]')
  await click(row('codex')+' .cli-expand')
  await ready(row('codex')+' .cli-last-check')
  assert((await js(find(row('codex')+' .cli-entry-body')+'.innerText')).includes('ChatGPT 앱의 로컬 대화 목록과 분리'), '기록 분리 안내')
  await js(find(row('codex')+' .cli-item-actions .button')+'.focus()')
  await click(row('codex')+' .cli-item-actions .button')
  await wait(find('.model-tools select')+'?.value === "codex"','모델 관리에서 선택한 하네스 열기')
  await ready('.model-tools [aria-label="모델 찾기"]')
  await layout('models')
  assert(await js('document.activeElement.matches(".cli-views [aria-pressed=true], .harness-secondary *")'), '행에서 모델 관리로 이동할 때 초점 유지')
  await click('.cli-views button:last-child')
  await ready('.harness-secondary:not([hidden]) .coral-settings')
  const field = '.coral-settings input[type=password]'
  await input(field,'unsaved-test')
  await click('.cli-views button:first-child')
  await click('.cli-views button:last-child')
  assert.equal(await js(find(field)+'.value'),'unsaved-test','화면 전환 시 작성 중인 계정 입력 유지')
  await input(field,'')
  await layout('accounts')
  await click('.cli-views button:first-child')
  await ready('.cli-refresh:enabled')
  await ready(row('codex')+' .cli-last-check')
  await click(row('codex')+' .cli-expand')
  await click(row('codex')+' .cli-upgrade')
  await wait(find('.cli-report')+'?.innerText.includes("취소")','업데이트 확인 대화상자 취소')
  await click('.cli-report [aria-label="관리 결과 닫기"]')
  await click('.cli-refresh')
  await ready('.cli-refresh:enabled')
  assert.equal(await js('!!document.querySelector(".cli-report")'),false,'새로고침 후 닫은 보고서를 다시 표시하지 않음')
  await input('.cli-filter input','@deepseek-ai')
  assert.deepEqual(await visible(),['deepseek'])
  await click('.cli-pick-all input')
  await ready('.cli-batch-actions')
  await click('.cli-batch-actions button:nth-child(2)')
  await ready(row('deepseek')+' .cli-switch[aria-checked=false]:enabled')
  await click(row('deepseek')+' .cli-switch')
  await ready(row('deepseek')+' .cli-switch[aria-checked=true]:enabled')
  await click('.cli-filter [aria-label="검색어 지우기"]')
  assert.equal((await visible()).length,12)
  await click('.cli-tools .button-primary')
  await ready('.cli-directory li')
  await layout('add')
  assert(await js('document.querySelector(".cli-management").getBoundingClientRect().top >= document.querySelector(".settings-title").getBoundingClientRect().bottom'), '하네스 추가 제목이 가려지지 않음')
  await click('.cli-discovery-head button:nth-child(2)')
  await ready('.cli-discovery [aria-label="설치된 CLI 찾기"]')
  await click('.cli-discovery-head button:last-child')
  await ready('.cli-edit form')
  await click('.cli-edit .form-actions button[type=button]')
  await click('.cli-management .quiet')
  await ready(row('opencode')+' .cli-connection[data-state=login]')
  nativeTheme.themeSource = 'dark'
  win.setContentSize(960,620)
  await wait('document.documentElement.style.colorScheme === "dark"','다크 모드')
  await click(row('opencode')+' .cli-expand')
  await js(find(row('opencode'))+'.scrollIntoView({block:"center"})')
  await layout('dark')
  assert(await js('document.querySelector(".harness-close").getBoundingClientRect().top >= document.querySelector(".settings").getBoundingClientRect().top'), '스크롤해도 제목과 닫기 표시')
  assert(await js('document.querySelector(".cli-views").getBoundingClientRect().top >= document.querySelector(".settings-title").getBoundingClientRect().bottom - 1'), '스크롤해도 탭 표시')
  await js(find(row('opencode')+' .cli-item-actions button:nth-child(2)')+'.focus()')
  await click(row('opencode')+' .cli-item-actions button:nth-child(2)')
  await ready('.harness-secondary:not([hidden]) .coral-settings')
  await wait(`(() => {
    const field = document.querySelector('.coral-settings input').getBoundingClientRect()
    return field.top >= document.querySelector('.cli-views').getBoundingClientRect().bottom &&
      field.bottom <= document.querySelector('.settings-body').getBoundingClientRect().bottom
  })()`,'고정 탭 아래에 계정 설정 입력란 표시')
  await wait('document.activeElement.matches(".cli-views [aria-pressed=true], .harness-secondary *")', '행에서 계정 관리로 이동할 때 초점 유지',1300)
  await click('.cli-views button:first-child')
  await wait(find('.settings-body')+'.scrollTop > 0','하네스 목록 스크롤 복원')
  await click('.harness-close')
  await wait('!'+find('.settings'),'관리창 닫기 완료')
  await click('.list-foot-links button:last-child')
  await ready('.settings-nav')
  await js('[...document.querySelectorAll(".settings-item")].find(b=>b.innerText.includes("하네스 관리")).click()')
  await ready(row('codex')+' .cli-connection[data-state=connected]')
  assert.equal(await js('!!document.querySelector(".cli-report")'),false,'재진입 후 취소 보고서가 다시 나타나지 않음')
  await click(row('extra')+' .cli-expand')
  await js(find(row('extra'))+'.scrollIntoView({block:"center"})')
  await layout('narrow')
  const focusTop = async () => {
    const bounds = await js(`(() => {
      const control = document.querySelector('.cli-entry[data-id=extra] .cli-title')
      control.focus()
      control.scrollIntoView({block:'start'})
      const a = control.getBoundingClientRect()
      const tabs = document.querySelector('.cli-views').getBoundingClientRect()
      const batch = document.querySelector('.cli-batch[data-selected=true]')?.getBoundingClientRect()
      const pane = document.querySelector('.settings-body').getBoundingClientRect()
      return { top:a.top, sticky:batch?.bottom ?? tabs.bottom, gap:tabs.top-pane.top }
    })()`)
    assert(bounds.top >= bounds.sticky - 1 && Math.abs(bounds.gap) <= 1,'고정 탭과 일괄 도구가 포커스된 행을 가리지 않아야 함 · '+JSON.stringify(bounds))
  }
  await focusTop()
  await click('.cli-pick-all input')
  await ready('.cli-batch-actions')
  await js('document.querySelector(".settings-body").scrollTop=0')
  await layout('batch')
  await narrow()
  await focusTop()
  await js('document.querySelector(".cli-manager").style.width="380px"')
  await js('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))')
  await focusTop()
  await js('document.querySelector(".cli-manager").style.width=""')
  await scope('connected')
  assert.deepEqual((await visible()).sort(),['antigravity','codex'])
  await js(find(row('codex')+' .cli-expand')+'.focus()')
  const realExpiry = process.argv.includes('--real-expiry')
  if (realExpiry) {
    console.log('관리 창의 연결 필터를 유지한 채 5분 만료 확인 중')
    const start = Date.now()
    await wait('!document.querySelector(".cli-entry")','화면을 조작하지 않아도 연결 결과 만료',315000)
    assert(Date.now()-start > 250000,'확인 직후 조기 만료')
    await wait('document.querySelector(".cli-summary [data-scope=attention] strong")?.textContent === "0"','로그인 필요 결과도 개별 만료')
    assert.deepEqual(await js('window.wwg.cliInventory().then(r=>r.installed.filter(i=>i.connection).map(i=>i.id))'),[])
    console.log('연결·로그인 결과의 실제 만료 확인 완료',Math.round((Date.now()-start)/1000)+'초')
  } else {
    // 실제 OS와 다른 프로세스의 시계는 유지하고, 검사 창에서 잠자기 복귀만 흉내 낸다.
    await js('window.qaNow=Date.now; Date.now=()=>window.qaNow()+300001; window.dispatchEvent(new Event("focus")); true')
    await wait('!document.querySelector(".cli-entry")','만료된 항목을 현재 연결 필터에서 제거')
  }
  assert(await js('document.activeElement === '+find('.cli-filter select')),'만료된 행의 초점이 상태 필터로 이동')
  assert.equal(await count('attention'),0)
  await scope('unchecked')
  for (const id of ['antigravity','codex','opencode']) {
    await ready(row(id)+' .cli-connection[data-state=unchecked]','만료 뒤 연결 확인 전으로 변경')
    assert.equal(await js('!!'+find(row(id)+' [data-auth]')),false)
  }
  if (!realExpiry) await js('Date.now=window.qaNow; delete window.qaNow; true')
  await scope('all')
  // 모델 목록이 정상이어도 본체 상태가 로그아웃이면 연결 성공에 포함될 수 없다.
  writeFileSync(trace+'.logout','')
  await check('codex','login',false)
  await click(row('codex')+' .cli-expand')
  await ready(row('codex')+' .cli-evidence [data-auth=login]')
  assert.match(await js(find(row('codex')+' .cli-evidence')+'.innerText'),/로그인 정보가 없습니다/)
  await scope('authenticated')
  assert.deepEqual(await visible(),[])
  // 터미널에서 인증 파일이 바뀐 뒤 복귀해도 모델 조회나 인증 명령을 다시 실행하지 않는다.
  await scope('login')
  await js(find(row('codex')+' .cli-expand')+'.focus()')
  const beforeFocus = readFileSync(trace,'utf8')
  const beforeAuth = readFileSync(trace+'.auth','utf8')
  writeFileSync(join(process.env.HOME,'.codex/auth.json'),'{}\n',{flag:'wx'})
  await js('window.dispatchEvent(new Event("focus")); true')
  await wait('!'+find(row('codex'))+' && !document.querySelector(".cli-report")','다른 창에서 바뀐 프로필의 만료 전 로그인 안내 제거',4000)
  assert(await js('document.activeElement === '+find('.cli-filter select')),'복귀 시 사라진 행에서 필터로 초점 복구')
  assert.equal(readFileSync(trace,'utf8'),beforeFocus,'창 복귀만으로 모델 재조회 금지')
  assert.equal(readFileSync(trace+'.auth','utf8'),beforeAuth,'창 복귀만으로 인증 명령 재실행 금지')
  await scope('all')
  await ready(row('codex')+' .cli-connection[data-state=unchecked]')
  await check('codex','login',false)
  // 계정 화면을 보는 사이에 프로필이 바뀌면 만료 시각 전에도 이전 결과가 남지 않아야 한다.
  await click('.cli-views button:last-child')
  await ready('.harness-secondary:not([hidden]) .coral-settings')
  writeFileSync(join(process.env.HOME,'.codex/config.toml'),'# WWG QA\n',{flag:'wx'})
  await click('.cli-views button:first-child')
  await ready('.cli-refresh:enabled')
  await ready(row('codex')+' .cli-connection[data-state=unchecked]','프로필이 바뀌면 이전 확인 결과 제거')
  assert.equal(await js('!!document.querySelector(".cli-report")'),false,'프로필이 바뀌면 이전 보고서 제거')
  writeFileSync(trace+'.corrupt','')
  await check('antigravity','failed')
  await scope('failed')
  assert.deepEqual(await visible(),['antigravity'])
  await click(row('antigravity')+' .cli-expand')
  await ready(row('antigravity')+' .cli-evidence [data-auth=unknown]')
  assert(!await js('document.body.innerText.includes("qa-corrupt-details")'),'손상된 응답 원문 노출 없음')
  await scope('connected')
  assert.deepEqual(await visible(),[])
  assert.equal(existsSync(trace+'.installer'),false,'사용자가 취소한 업데이트를 실행하지 않음')
  assert(readFileSync(trace,'utf8').includes('session/new'))
  console.log('하네스 관리 화면 확인 완료 · 설치 상태, 명시적 연결, 로그인, 모델, 선택, 업데이트 취소, 추가, 다크 모드, 좁은 창')
}
