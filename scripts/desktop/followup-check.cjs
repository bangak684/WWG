// 가짜 CLI에 전달된 요청을 기록 순서대로 검사한다. 작업함에서도 같은 대기열에 접근한다.
const { ipcMain } = require('electron')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')

module.exports = async function verify({ registerIpc, manager, view, trace, win, js, until }) {
  const prompts = () => readFileSync(trace,'utf8').trim().split('\n').map(s=>JSON.parse(s))
    .filter(r=>r.method==='session/prompt').map(r=>r.prompt)
  const start = prompts().length
  const draw = async (dark = false) => {
    await js('window.renderQueue('+JSON.stringify(view)+','+dark+')')
    await js('new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(()=>ok(true))))')
  }
  const actions = []
  let resumeQueue
  const hold = new Promise(resolve => { resumeQueue = resolve })
  registerIpc({
    manager, agents:[{id:'codex',name:'Test'}], getWorkspaces:()=>[view.dir], confirm:async () => false,
    handle(channel, run) {
      if (channel !== 'wwg:send' && channel !== 'wwg:followup') return
      ipcMain.handle(channel, async (_, ...args) => {
        assert.equal(args[0],view.key)
        if (channel === 'wwg:followup') {
          actions.push(args[2])
          if (args[2] === 'resume') await hold
        }
        return run(...args)
      })
    },
  })
  try {
    const questions = ['인증 서비스 오류','인증 서비스 시간 초과','만료 오류','보관해 둔 첫 질문','이어지는 질문','수정할 질문']
    for (const text of questions) await manager.send(view.key,text)
    await until(()=>view.outbox?.paused?.includes('로그인'),'인증 만료 뒤 전송 보류')
    assert.deepEqual(prompts().slice(start),questions.slice(0,3))
    assert.deepEqual(view.outbox.items.map(i=>i.preview),questions.slice(3))
    win.setContentSize(380,600)
    await draw(true)
    const resume = 'document.querySelector(".composer .followup-top .quiet")'
    const text = 'document.querySelector(".composer textarea")'
    assert.equal(await js(resume+'.textContent'),'전송 재개')
    assert(await js('document.querySelector(".composer .followup-note").textContent.includes("로그인")'))
    assert.equal(await js('document.querySelectorAll(".composer .followup-item").length'),3)
    assert(await js('document.querySelector(".composer-cli").disabled'))
    assert(await js('[...document.querySelectorAll(".composer,.composer .followup-item,.composer .followup-list,.msg-error")].every(e=>e.scrollWidth<=e.clientWidth+1)'))
    await js('document.querySelector(".composer .followup-scroll > :last-child .followup-tools .quiet").click()')
    await until(()=>js(text+'.value === "수정할 질문"'),'내용을 입력창에 되돌림')
    assert.equal(view.outbox.items.length,2)
    await draw()
    assert(await js('document.activeElement.matches(".composer textarea")'))
    assert(await js('[...document.querySelectorAll(".composer .followup-tools .quiet")].every(b=>b.disabled)'))
    await js(resume+'.click()')
    await until(()=>actions.includes('resume'),'전송 재개 요청 도착')
    assert(await js('[...document.querySelectorAll(".followup-list button")].every(b=>b.disabled)'),
      '재개 요청을 처리하는 동안 같은 대화와 작업함의 대기열 단추를 함께 잠금')
    await js(resume+'.click(); document.querySelector(".qa-inbox .followup-top .quiet").click()')
    resumeQueue()
    await until(()=>view.state==='idle' && !view.outbox,'보류한 질문만 이어 보내기')
    await draw()
    assert.deepEqual(actions,['edit','resume'])
    assert.deepEqual(prompts().slice(start),questions.slice(0,5))
    assert.equal(await js('!!document.querySelector(".composer .followup-list")'),false)
    assert.equal(await js(text+'.value'),'수정할 질문')
    await js(text+'.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}))')
    await until(()=>view.state==='idle' && prompts().length === start+questions.length,'수정한 질문 직접 전송')
    await draw()
    assert.deepEqual(prompts().slice(start),questions)
    assert(await js('!document.querySelector(".composer-cli").disabled && !document.querySelector(".composer textarea").value'))
    console.log('인증 서비스 일시 장애 2건 후 토큰 만료 · 대기 3건 보존, 수정 및 재개 후 각 1회 전송')
  } finally {
    resumeQueue()
    ipcMain.removeHandler('wwg:followup')
    ipcMain.removeHandler('wwg:send')
  }
}
