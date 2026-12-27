import type { Root } from 'react-dom/client'
import type { SessionView } from '../../src/shared/types'
import { SubagentPanel } from '../../src/renderer/src/SubagentPanel'
import { Rail, releaseAssignment } from '../../src/renderer/src/Rail'
import { RequestCard } from '../../src/renderer/src/RequestCard'
import { applyLook } from '../../src/renderer/src/applyLook'

const frame = () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
const noop = () => {}

async function checkAssignment(root: Root, view: SessionView) {
  const failures: string[] = []
  const calls: string[] = []
  let reject!: (error: Error) => void
  const start = (agent: string) => new Promise<void>((_,fail) => { calls.push(agent); reject = fail })
  const show = async (key: string, ids = ['codex','opencode']) => {
    root.render(<div className="app" style={{gridTemplateColumns:'316px',height:580}}><aside className="rail">
      <Rail key={key} view={{...view,key}} agents={ids.map(id=>({ id, name:id.repeat(30) }))}
        modelState={{models:[],status:null,failed:false,retry:noop}} mode="summary" onMode={noop} onResult={noop}
        clis={[]} hidden={[]} onStartSubagent={start}/>
    </aside></div>)
    await frame()
    document.querySelector<HTMLDetailsElement>('.rail [data-section=subagents]')!.open = true
  }
  const parent = 'qa-parent'
  const sibling = 'qa-sibling'
  const form = () => document.querySelector<HTMLFormElement>('.subagent-start')!
  const area = () => form().querySelector('textarea')!
  await show(parent)
  const task = '보관할 위임 초안'
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(area(),task)
  area().dispatchEvent(new Event('input',{bubbles:true}))
  await show(sibling)
  if (area().value) failures.push('다른 부모에서 위임 초안 노출')
  await show(parent,['opencode'])
  const picker = form().querySelector('select')!
  if (picker.value || !form().querySelector('button:disabled')) failures.push('원래 CLI가 사라지면 재선택 필요')
  picker.value = 'opencode'
  picker.dispatchEvent(new Event('change',{bubbles:true}))
  await frame()
  form().requestSubmit()
  await show(sibling)
  await show(parent)
  form().requestSubmit()
  if (!area().disabled || calls.join() !== 'opencode') failures.push('대화 이동 후 같은 위임을 두 번 시작')
  reject(new Error('실행 실패 · '+'오류'.repeat(80)))
  await frame()
  if (area().disabled || area().value !== task || !form().querySelector('[role=alert]')) failures.push('위임 실패 뒤 초안·오류 유실')
  if (form().scrollWidth > form().clientWidth + 1) failures.push('좁은 요약에서 CLI·위임 오류가 잘림')
  releaseAssignment(parent)
  releaseAssignment(sibling)
  await show(sibling)
  await show(parent)
  if (area().value) failures.push('세션 제거 뒤 같은 키에서 위임 초안 노출')
  return failures
}

export async function checkPanel(root: Root, view: SessionView) {
  const failures = await checkAssignment(root,view)
  const long = 'test-very-long-id-'.repeat(12)
  const base: SessionView = {
    ...view, key:'qa-panel', parentKey:'qa-parent', subagent:true, title:long, model:long,
    state:'requires_action', effortChoices:[{value:'custom',displayName:long}],
    outbox:{items:[{id:'one',preview:long,effort:'custom',images:0,issue:long}],paused:'권한 확인이 필요합니다.'},
    pending:[
      {id:'one',kind:'permission',toolName:long,input:{path:long},always:[long]},
      {id:'two',kind:'question',questions:[{question:long,header:long,multiSelect:false,options:[{label:long,description:long}]}]},
    ],
  }
  const show = async (sample: SessionView, width: number, mirror = false) => {
    root.render(<div className="app" style={{gridTemplateColumns:width+'px',height:580}}>
      <SubagentPanel key={sample.key} view={sample} cli={long} onClose={noop} onOpenMain={noop}/>
      {mirror && <div hidden className="qa-inbox"><RequestCard sessionKey={sample.key} request={sample.pending[0]}/></div>}
    </div>)
    await frame()
  }
  for (const mode of ['dark','light'] as const) {
    applyLook({theme:'wwg',mode})
    for (const width of [300,325,380]) {
      await show(base,width)
      for (const el of document.querySelectorAll<HTMLElement>('.subagent-panel,.subagent-panel-head,.subagent-panel-body,.card,.card-head,fieldset,.option,.subagent-panel-foot,.followup-top,.followup-item,.followup-list')) {
        if (el.scrollWidth > el.clientWidth + 2) failures.push([mode,width,el.className||el.tagName,el.clientWidth,el.scrollWidth].join(' '))
      }
      if (document.querySelector('.subagent-panel .thinking')) failures.push('승인을 기다리는 동안 작업 중 표시')
    }
  }
  const question: SessionView = { ...base, key:'qa-question', outbox:undefined, pending:[{
    id:'same', kind:'question', questions:[{question:'검증 범위', header:'', multiSelect:false, options:[{label:'전체',description:''}]}],
  }] }
  const input = () => document.querySelector<HTMLInputElement>('.subagent-panel .option-free input')!
  const content = '표시 오류와 대기 질문'
  await show(question,300,true)
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input(),content)
  input().dispatchEvent(new Event('input',{bubbles:true}))
  await frame()
  if (document.querySelector<HTMLInputElement>('.qa-inbox .option-free input')?.value !== content) failures.push('작업함과 담당자 패널의 답변 불일치')
  await show({...question,key:'qa-other'},300)
  if (input().value) failures.push('같은 질문 ID를 쓰는 다른 담당자에게 답변 노출')
  await show(question,300)
  if (input().value !== content) failures.push('담당자 전환 중 입력한 답변 유실')
  const enter = (extra: KeyboardEventInit) => input().dispatchEvent(new KeyboardEvent('keydown',{ key:'Enter',bubbles:true,cancelable:true,...extra }))
  enter({isComposing:true})
  enter({repeat:true})
  await frame()
  if (input().matches(':disabled')) failures.push('조합 중·반복 Enter로 답변 전송')
  enter({})
  enter({})
  await frame()
  await show({...question,key:'qa-other'},300)
  await show(question,300)
  if (!input().matches(':disabled')) failures.push('전송한 답변을 다시 보낼 수 있음')
  await show({...question,pending:[]},300)
  await show({...question,pending:structuredClone(question.pending)},300)
  if (input().value || input().matches(':disabled')) failures.push('ID를 재사용한 새 질문에 직전 답변 노출')
  const stream: SessionView = {
    ...base,key:'qa-reading',state:'running',pending:[],outbox:undefined,
    entries:Array.from({length:35},(_,i)=>({id:String(i),kind:'assistant' as const,text:'지난 내용 '+i})),
    streamingText:'진행 중',
  }
  await show(stream,300)
  const body = document.querySelector<HTMLElement>('.subagent-panel-body')!
  body.scrollTop = 60
  await frame()
  await show({...stream,streamingText:long.repeat(4)},300)
  if (Math.abs(body.scrollTop - 60) > 1) failures.push('이전 기록을 읽을 때 스크롤 위치 변경')
  const picture = (src: string, pictureFallbacks?: string[]): SessionView => ({
    ...stream,key:'qa-picture',state:'idle',streamingText:'',
    entries:[{id:'same-entry',kind:'assistant',text:'',picture:src,pictureFallbacks}],
  })
  const check = async (test: () => unknown, message: string) => {
    for (let i=0; i<60; i++) {
      if (test()) return
      await frame()
    }
    failures.push(message)
  }
  const canvas = document.createElement('canvas')
  canvas.width = 42
  canvas.height = 30
  const valid = canvas.toDataURL('image/png')
  await show(picture('data:image/png;base64,iVBORw0KGgo='),300)
  await check(() => document.querySelector('.picture-info')?.textContent?.includes('미리 볼 수 없는'),'손상된 이미지 안내')
  await show(picture(valid),300)
  const width = () => document.querySelector<HTMLImageElement>('.picture-card img')?.naturalWidth
  await check(() => width() === 42,'같은 위치에서 정상 이미지로 교체')
  await show(picture('qa-missing.png',['qa-archive.png']),300)
  await check(() => width() === 960,'사본으로 대체한 원본의 축소본 디코딩')
  const caption = document.querySelector<HTMLElement>('.picture-caption')
  if (!caption?.textContent?.includes('DeepSeek 사본') || !caption.textContent.includes('1600 × 800')) failures.push('사본 출처와 원본 크기 표시')
  if (caption && caption.scrollWidth > caption.clientWidth + 1) failures.push('좁은 하위 패널에서 사본 표시가 잘림')
  const enlarge = () => document.querySelector<HTMLButtonElement>('.picture-card')?.click()
  enlarge()
  await check(() => document.querySelector<HTMLImageElement>('.picture-view[open] img')?.naturalWidth === 1600,'실제 크기로 원본 열기')
  document.querySelector<HTMLDialogElement>('.picture-view')?.close()
  await check(() => !document.querySelector('.picture-view'),'원본 닫기')
  await show(picture('qa-changed.png'),300)
  await check(() => width() === 960,'교체 전 가로 이미지 축소본')
  document.querySelector<HTMLButtonElement>('.picture-card')?.focus()
  enlarge()
  const opened = () => document.querySelector<HTMLImageElement>('.picture-view[open] img')
  await check(() => opened()?.naturalWidth === 640,'파일 교체 뒤 세로 원본 읽기')
  await frame()
  const actual = opened()?.getBoundingClientRect()
  if (!actual || Math.abs(actual.width / actual.height - 640/960) > .002 ||
    !document.querySelector('.picture-view header')?.textContent?.includes('640 × 960')) failures.push('교체된 원본 크기와 종횡비')
  document.querySelector<HTMLButtonElement>('.picture-view [aria-label="확대"]')?.click()
  await frame()
  if (!actual || Math.abs((opened()?.offsetWidth ?? 0) / actual.width - 1.25) > .01) failures.push('세로 원본 확대')
  document.querySelector<HTMLButtonElement>('.picture-view [aria-label="닫기"]')?.click()
  await check(() => !document.querySelector('.picture-view') && document.activeElement?.matches('.picture-card'),'이미지를 닫은 뒤 원래 단추로 초점 복귀')
  await show(picture('qa-protected.png',['qa-missing.png']),300)
  await check(() => document.querySelector('.picture-info')?.textContent?.includes('프로젝트 밖'),'외부 파일 확인 대기')
  const requestImage = () => {
    const button = document.querySelector<HTMLButtonElement>('.picture-info button')
    button?.focus()
    button?.click()
    button?.click()
  }
  requestImage()
  await check(() => width() === 1600,'명시적으로 허용한 외부 이미지 표시')
  if (!document.activeElement?.matches('.picture-card')) failures.push('프로젝트 밖 이미지 확인 후 초점 유실')
  await show(picture('qa-protected.png',['qa-missing.png']),300)
  await frame()
  await show(picture('qa-damaged.png'),300)
  await check(() => width() === 960,'원본 열기 전 정상 축소본')
  enlarge()
  await check(() => document.querySelector('.picture-info[role=alert]') && !document.querySelector('.picture-view[open]'),'손상된 원본을 열면 축소본에서 오류 안내')
  await show({...picture(valid), entries:[{id:'twice',kind:'user',text:'',images:2,previews:[valid,valid]}]},300)
  await check(() => document.querySelectorAll('.sent-pictures .picture-card').length === 2,'같은 첨부 이미지 두 장 표시')
  await show(picture('https://example.invalid/photo.png?signature=qa-hidden'),300)
  if (document.querySelector('.picture-card') || !document.querySelector('.picture-info button')) failures.push('웹 이미지 사용자 동작 전 표시')
  requestImage()
  await frame()
  await check(() => document.querySelector('.picture-info button:enabled') && !document.querySelector('.picture-info [role=alert]'),'웹 이미지 취소는 오류로 표시하지 않음')
  if (!document.activeElement?.matches('.picture-info button')) failures.push('웹 이미지 확인 취소 뒤 초점 유실')
  requestImage()
  await check(() => document.querySelector('.picture-info [role=alert]')?.textContent?.includes('연결 실패'),'이미지 네트워크 오류 안내')
  if (document.body.innerText.includes('qa-hidden') || !document.activeElement?.matches('.picture-info button')) failures.push('이미지 오류 뒤 주소 노출 또는 재시도 초점 유실')
  requestImage()
  await check(() => width() === 640,'이미지 오류 뒤 명시적 재시도로 복구')
  if (!document.activeElement?.matches('.picture-card')) failures.push('웹 이미지 복구 뒤 초점 유실')
  await show(picture(valid),300)
  await show(picture('https://example.invalid/photo.png?signature=qa-hidden'),300)
  requestImage()
  const editor = document.querySelector<HTMLTextAreaElement>('.subagent-panel textarea')!
  editor.focus()
  await check(() => width() === 640,'다운로드 중 편집기로 이동')
  if (document.activeElement !== editor) failures.push('다운로드 완료 시 작성 중인 입력란 초점 유실')
  return failures
}
