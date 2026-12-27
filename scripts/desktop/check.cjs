const { app, BrowserWindow, ipcMain } = require('electron')
const assert = require('node:assert/strict')
const { mkdirSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { pathToFileURL } = require('node:url')

const home = process.env.WWG_QA_HOME
assert(home && home === process.env.HOME)
app.setPath('home', home)
app.setPath('userData', home)
app.commandLine.appendSwitch('use-mock-keychain')
app.dock?.hide()
async function until(read, detail) {
  const limit = Date.now() + 6500
  while (!await read()) {
    assert(Date.now() < limit, detail)
    await delay(30)
  }
}

async function verify() {
  const { SessionManager, acpSdk, createSessionIndex, registerIpc } = await import(pathToFileURL(join(home, 'main/main-entry.js')).href)
  const trace = join(home, 'lifecycle.jsonl')
  const args = [resolve('src/main/fixtures/fake-acp.mjs'), trace, 'lifecycle']
  const cli = acpSdk({ id: 'codex', command: process.env.WWG_QA_NODE, name: 'Test', args }, createSessionIndex(join(home, 'index.json')))
  const manager = new SessionManager({
    sdk: {}, agents: { codex: cli }, env: { HOME: home }, emit: () => {},
    readGit: async () => ({ isRepo: false, branch: null, changes: [] }),
  })
  const win = new BrowserWindow({ show: false, width: 820, height: 820, webPreferences: {
    contextIsolation: true, sandbox: true, backgroundThrottling: false, preload: join(__dirname, 'preload.cjs'),
  } })
  const js = code => win.webContents.executeJavaScript(code)
  const draw = async (view, dark = false) => {
    await js('window.renderTest(' + JSON.stringify(view) + ',' + dark + ')')
    await js('new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(() => ok(true))))')
  }
  const capture = async (name) => {
    assert(await js(`(() => {
      const d = document.querySelector('dialog')
      const b = d.querySelector('.button-primary').getBoundingClientRect()
      const f = d.querySelector('footer').getBoundingClientRect()
      const box = d.getBoundingClientRect()
      return b.bottom <= f.bottom && b.top >= f.top && b.right <= box.right &&
        f.bottom <= box.bottom && box.bottom <= innerHeight && d.scrollWidth <= d.clientWidth + 1
    })()`), name + ' 진단 작업 단추가 잘렸습니다.')
    if (!process.argv.includes('--screenshots')) return
    const dir = resolve('release/desktop-screenshots')
    mkdirSync(dir, { recursive: true })
    await js('Promise.allSettled(document.getAnimations().map(x => x.finished)).then(() => true)')
    await delay(80)
    const shot = await win.webContents.capturePage()
    assert(!shot.isEmpty())
    writeFileSync(join(dir, name + '.png'), shot.toPNG())
  }
  const errors = []
  win.webContents.on('console-message', data => {
    if (data.level === 'error') errors.push(data.message)
  })
  try {
    const view = await manager.open(home, null, 'codex')
    const current = async (_, key) => { assert.equal(key, view.key); return manager.processSample(key) }
    ipcMain.handle('sample', current)
    ipcMain.handle('reconnect', async (_, key) => { assert.equal(key, view.key); await manager.reconnect(key); return true })
    await manager.models(view.key)
    await win.loadFile(join(home, 'web/index.html'))
    for (const [name,width,height] of [['qa-valid.png',1600,800], ['qa-portrait.png',640,960]]) {
      const bytes = await js(`(() => {
        const canvas = document.createElement('canvas')
        canvas.width = ${width}
        canvas.height = ${height}
        canvas.getContext('2d').fillRect(0,0,1000,500)
        return canvas.toDataURL('image/png').split(',')[1]
      })()`)
      writeFileSync(join(home,name),Buffer.from(bytes,'base64'))
    }
    const reads = []
    const downloads = []
    ipcMain.handle('qa-import-picture', async (_,url,mode) => {
      assert.equal(url,'https://example.invalid/photo.png?signature=qa-hidden')
      assert.equal(mode,'view')
      downloads.push(url)
      if (downloads.length === 1) return { problem:'cancelled' }
      if (downloads.length === 2) return { problem:'imageNetwork' }
      return manager.picture(view.key,'qa-portrait.png')
    })
    ipcMain.handle('qa-picture', async (_,key,path,mode,entryId) => {
      assert.equal(key,'qa-picture')
      assert.equal(entryId,'same-entry')
      reads.push([path,mode])
      if (path === 'qa-protected.png' && mode !== true) return { problem: 'outside' }
      if (path === 'qa-damaged.png' && mode === undefined) return { data:'data:image/png;base64,iVBORw0KGgo=' }
      if (path === 'qa-missing.png') return { problem:'missing' }
      assert(['qa-archive.png','qa-protected.png','qa-damaged.png','qa-changed.png'].includes(path))
      const name = path === 'qa-changed.png' && mode === undefined ? 'qa-portrait.png' : 'qa-valid.png'
      const reply = await manager.picture(view.key, name, undefined, mode === 'thumbnail', entryId)
      return path === 'qa-archive.png' ? { ...reply, archived:true } : reply
    })
    assert.equal(await js('typeof window.renderTest'), 'function')
    assert.deepEqual(await js('window.checkInventory()'), [], '설치 정보 복원과 인증 조기 만료')
    assert.deepEqual(await js('window.checkComposer(' + JSON.stringify(view) + ')'), [], '긴 모델명과 추론 강도를 한 줄에 표시')
    win.setContentSize(960,600)
    assert.deepEqual(await js('window.checkHistory()'), [], '작업함에서 하위 기록 좁히기와 늦은 응답 구분')
    const picker = await js('window.checkPicker(' + JSON.stringify(view) + ')')
    assert.deepEqual(picker, [], '모델 선택 확인 실패 · ' + picker.join(', '))
    win.setContentSize(820,820)
    const answers = []
    ipcMain.handle('wwg:answer', (_,key,id,answer) => { answers.push({key,id,answer}) })
    const panel = await js('window.checkPanel(' + JSON.stringify(view) + ')')
    if (downloads.length !== 4) panel.push('자동 다운로드 또는 한 번 눌러 여러 번 요청 · ' + downloads.length)
    ipcMain.removeHandler('wwg:answer')
    if (answers.length !== 1) panel.push('답변 전송 횟수 ' + answers.length)
    else assert.deepEqual(answers[0],{key:'qa-question',id:'same',answer:{kind:'answers',answers:{'검증 범위':'표시 오류와 대기 질문'}}})
    if (reads.filter(([,mode]) => mode === true).length !== 1) panel.push('직접 확인 한 번당 한 번만 원본 요청')
    if (!reads.some(([path,mode]) => path === 'qa-archive.png' && mode === undefined)) panel.push('선택된 사본의 원본 열기')
    assert.deepEqual(panel, [], '하위 패널 확인 실패 · ' + panel.join(', '))
    await manager.send(view.key, '실행 중 종료')
    await until(() => view.state === 'error', '중단된 연결을 감지하지 못함')
    const id = view.sessionId
    const originalSize = view.entries.length
    await draw(view)
    const button = 'document.querySelector(".health-trigger")'
    const dialog = 'document.querySelector(".health-dialog")'
    await js(button + '.click()')
    await until(() => js(dialog + '?.open'), '진단 창 열기')
    await until(() => js('!!document.querySelector(".health-resources")'), '앱 자원 합계를 표시하지 못함')
    await capture('lost')
    await js('document.querySelector(".health-dialog .button-primary").click()')
    await until(() => view.health.connection === 'connected', '다시 연결 실패')
    await draw(view)
    await until(() => js('document.querySelector(".health-resources dd")?.textContent.includes("CPU")'), 'CLI 사용량을 표시하지 못함')
    assert.equal(view.sessionId, id)
    assert.equal(view.entries.length, originalSize)
    await js('document.querySelector(".health-dialog footer .quiet").click()')
    await until(() => js('window.copied().includes("연결됨")'), '진단 복사 실패')
    const copy = await js('window.copied()')
    for (const secret of [id, view.key, home, '실행 중 종료']) assert(!copy.includes(secret))
    await js('document.querySelector(".health-dialog header button").click()')
    await until(() => js('!document.querySelector("dialog")'), '진단 창 닫기')
    await manager.send(view.key, '실시간')
    await until(() => view.state === 'idle', '연결 복구 후 전송 실패')
    assert.equal(view.turnUsage.outputTokens, 8)
    assert(view.health.peakRate > 0 && view.turnLive.average > 0)
    await draw(view, true)
    await js(button + '.click()')
    await until(() => js(dialog + '?.open && !!document.querySelector(".health-resources")'), '진단 다시 열기')
    assert(await js(dialog + '.textContent.includes("토큰/초")'), '응답 완료 후 진단 속도 표시')
    assert(await js('document.querySelector(".turn-average")?.textContent.includes("토큰/초")'), '대화 평균 속도 표시')
    await capture('done-dark')
    win.setContentSize(430, 520)
    await draw({ ...view, state: 'running', turnStartedAt: Date.now() - 65000,
      health: { connection: 'connected', phase: 'reasoning', lastSignalAt: Date.now() - 61000 },
      turnLive: undefined, turnUsage: null }, false)
    await until(() => js(button + '.textContent.includes("새 신호 없음")'), '긴 대기의 안내 상태')
    await capture('quiet-compact')
    assert(await js(dialog + '.scrollWidth <= ' + dialog + '.clientWidth + 1'))
    assert(await js(button + '.getBoundingClientRect().right <= innerWidth'))
    assert.equal(await js('document.querySelector(".health-dialog .button-primary").textContent'), '대화로 돌아가기')
    await require('./followup-check.cjs')({ registerIpc, manager, view, trace, win, js, until })
    await require('./team-check.cjs')({ home, win, js, until })
    assert.deepEqual(errors, [])
    console.log('Electron 검사 통과 · 연결 종료, 수동 복구, 같은 세션, 자원 사용량, 진단 복사, 다크 모드, 좁은 화면')
  } finally {
    await manager.closeAll()
    if (!win.isDestroyed()) win.destroy()
  }
}
app.whenReady().then(verify).then(() => app.exit(0), err => { console.error(err); app.exit(1) })
