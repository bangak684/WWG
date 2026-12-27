import type { Root } from 'react-dom/client'
import { Inbox } from '../../src/renderer/src/Inbox'
import { SessionSheet } from '../../src/renderer/src/SessionSheet'
import type { Found } from '../../src/renderer/src/store'

const frame = () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))

// 실제 세션을 열지 않고, 화면을 떠난 뒤에 도착하는 기록 조회 응답을 제어한다.
export async function checkHistory(root: Root) {
  const failures: string[] = []
  const history: Found[] = Array.from({length:67},(_,i)=>({dir:i ? '/검사/배포' : '/검사/'+'긴프로젝트'.repeat(35),row:{
    key:null, sessionId:String(i), agent:'codex', title:i===66 ? '마지막 담당자' : '작업 '+i,
    state:'idle', needsAnswer:false, unread:false, subagent:true, lastModified: Date.UTC(2026,0,1,0,0,i),
  }}))
  const replies: ((issue?: string) => void)[] = []
  const selected: string[] = []
  let closed = 0
  const show = async (key: string) => {
    root.render(<Inbox key={key} history={history} showHistory views={{}} questions={[]}
      agents={[{id:'codex',name:'테스트 CLI'}]} restore={async()=>{}} select={()=>{}}
      openHistory={async (item, current) => {
        const issue = await new Promise<string | undefined>(done => replies.push(done))
        if (!current()) return
        if (issue) throw new Error(issue)
        selected.push(item.row.sessionId!)
      }} close={()=>{closed++}} />)
    await frame()
  }
  const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!
  const filter = () => document.querySelector<HTMLInputElement>('.inbox input[type=search]')!
  const find = async (query: string) => {
    const input = filter()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,query)
    input.dispatchEvent(new Event('input',{bubbles:true}))
    await frame()
  }
  const open = () => {
    const trigger = button('.child-history li > button')
    trigger.focus()
    trigger.click()
    trigger.click()
  }
  await show('first')
  const times = [...document.querySelectorAll('.child-history time')].map(t=>t.textContent)
  if (times.length !== 30 || new Set(times).size !== 30) failures.push('같은 분의 하위 기록을 초 단위로 구분하지 못함')
  const stamp = document.querySelector('.child-history time')!.getBoundingClientRect()
  const meta = document.querySelector('.child-history small')!.getBoundingClientRect()
  if (stamp.right > meta.right+1 || stamp.left < meta.left || !stamp.width) failures.push('긴 프로젝트 경로에서 시각 잘림')
  if (document.querySelector('.child-history .dot')!.getBoundingClientRect().width < 7) failures.push('하위 기록의 상태 표시 잘림')
  if (document.querySelector('.child-history li > button > small')?.textContent !== '기록') failures.push('열지 않은 기록을 실행 대기로 표시')
  await find('해당 없음')
  if (document.querySelector('.child-history li, .child-history + button') ||
      !document.querySelector('.inbox [role=status]')?.textContent?.includes('없습니다')) failures.push('하위 기록 필터 빈 결과')
  const query = '마지막 배포 테스트'.normalize('NFD')
  await find(query)
  if (document.querySelectorAll('.child-history li').length !== 1 ||
      document.querySelector('.child-history li')?.getAttribute('aria-setsize') !== '1') failures.push('전체 기록에서 한글 제목·프로젝트·CLI로 좁히기')
  open()
  await frame()
  button('.inbox nav button:nth-child(3)').click()
  await frame()
  if (filter().value) failures.push('하위 기록과 세션 초안 검색어 혼용')
  button('.inbox nav button:last-child').click()
  await frame()
  if (filter().value !== query) failures.push('탭 이동 중 하위 기록 필터 유실')
  open()
  await frame()
  if (replies.length !== 2) return [...failures,'중복 열기 방지 또는 탭 전환 뒤 재시도 실패']
  replies[0]()
  await frame()
  if (closed || selected.length || !filter().disabled) failures.push('이전 응답이 새 작업을 종료함')
  replies[1]('기록 열기 실패')
  await frame()
  if (filter().disabled || !document.querySelector('.inbox [role=alert]')) failures.push('기록 열기 실패 뒤 재시도 불가')
  if (!document.activeElement?.matches('.child-history li > button')) failures.push('기록 조회 실패 뒤 초점 유실')
  open()
  await frame()
  replies[2]()
  await frame()
  if (selected.join() !== '66' || closed !== 1) failures.push('확인한 하위 기록만 한 번 열기')
  await show('second')
  open()
  await frame()
  document.querySelector<HTMLDialogElement>('.inbox[open]')!.close()
  await frame()
  replies[3]()
  await frame()
  if (selected.join() !== '66' || closed !== 2) failures.push('기록 조회 도중 작업함을 닫아도 화면이 전환됨')

  const api = window.wwg as typeof window.wwg & {
    pendingChanges(): string[][]
    finishChanges(result?: boolean, issue?: string): void
  }
  let changes = 0
  const showSheet = async (key: string, sessionId = 'qa-history') => {
    root.render(<SessionSheet key={key} sessionId={sessionId} title="원래 이름" pinned subagent
      onChanged={() => { changes++ }} onRole={()=>{}} onTogglePin={()=>{}} onClose={()=>{}}/>)
    await frame()
  }
  await showSheet('first')
  const sheet = document.querySelector<HTMLDialogElement>('.sheet[open]')!
  const remove = button('.sheet .button-danger')
  const archive = button('.sheet [title*="목록에서 숨깁니다"]')
  const submit = button('.sheet button[type=submit]')
  const name = sheet.querySelector<HTMLInputElement>('input[type=text]')!
  const oneCall = (action: string) => {
    const calls = api.pendingChanges()
    if (calls.length !== 1 || calls[0][0] !== action || calls[0][1] !== 'qa-history')
      failures.push('기록 관리 중복 요청 · ' + calls.map(row => row[0]).join(', '))
    if (!sheet.querySelector('[aria-busy=true]') || !sheet.querySelector('[role=status]') ||
        sheet.querySelector('.form-actions button:enabled')) failures.push('기록 처리 중 안내 또는 동작 잠금 누락')
  }
  remove.focus()
  remove.click()
  remove.click()
  archive.click()
  await frame()
  oneCall('delete')
  api.finishChanges(false)
  await frame()
  if (!sheet.open || changes || document.activeElement !== remove) failures.push('삭제 취소 뒤 관리 창과 초점 유지 실패')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(name,'입력한 이름')
  name.dispatchEvent(new Event('input',{bubbles:true}))
  await frame()
  submit.focus()
  submit.click()
  submit.click()
  remove.click()
  await frame()
  oneCall('rename')
  if (api.pendingChanges()[0]?.[2] !== '입력한 이름') failures.push('기록 이름 변경 요청 불일치')
  api.finishChanges(undefined, '저장할 수 없습니다. ' + '1234567890'.repeat(30))
  await frame()
  if (name.value !== '입력한 이름' || !sheet.querySelector('[role=alert]') || submit.disabled ||
      document.activeElement !== submit) failures.push('기록 관리 실패 뒤 이름·초점·재시도 보존 실패')
  sheet.style.width = '320px'
  if (sheet.scrollWidth > sheet.clientWidth+1 || sheet.querySelector('.form-actions')!.scrollWidth > sheet.clientWidth+1)
    failures.push('좁은 관리 창에서 긴 오류 또는 작업 단추 잘림')
  archive.focus()
  archive.click()
  archive.click()
  await frame()
  oneCall('archive')
  api.finishChanges()
  await frame()
  if (changes !== 1 || sheet.open) failures.push('기록 보관 성공 후 목록을 한 번만 갱신')
  await showSheet('change')
  const rename = document.querySelector<HTMLInputElement>('.sheet input[type=text]')!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(rename,'새 이름')
  rename.dispatchEvent(new Event('input',{bubbles:true}))
  await frame()
  button('.sheet button[type=submit]').click()
  await frame()
  button('.sheet [aria-label="세션 관리 닫기"]').click()
  await showSheet('another', 'other-history')
  if (button('.sheet .button-danger').disabled) failures.push('다른 기록까지 관리 작업 잠김')
  await showSheet('reopen')
  button('.sheet .button-danger').click()
  await frame()
  if (api.pendingChanges().map(call=>call[0]).join() !== 'rename') failures.push('관리 창을 다시 열어 진행 중인 변경과 중복 요청')
  api.finishChanges(undefined,'변경 거절')
  await frame()
  if (button('.sheet button[type=submit]').disabled || !document.querySelector('.sheet [role=alert]')?.textContent?.includes('변경 거절') ||
      document.querySelector<HTMLInputElement>('.sheet input[type=text]')!.value !== '새 이름')
    failures.push('다시 연 관리 창에서 이름 변경 오류 또는 입력 유실')
  button('.sheet button[type=submit]').click()
  await frame()
  button('.sheet [aria-label="세션 관리 닫기"]').click()
  await showSheet('success')
  api.finishChanges()
  await frame()
  if (Number(changes) !== 2 || document.querySelector('.sheet[open]')) failures.push('다시 연 관리 창에서 변경 완료 반영 실패')
  return failures
}
