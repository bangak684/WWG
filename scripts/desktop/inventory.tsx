import type { Root } from 'react-dom/client'
import type { AgentSettings } from '../../src/shared/agents'
import type { CliInventory } from '../../src/shared/cli'
import { CliManager } from '../../src/renderer/src/CliManager'

const frame = () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
const noop = () => {}

// 프로필을 바꾼 뒤 경로 조회가 중단되는 상황. 실제 계정이나 파일을 읽지 않는다.
export async function checkInventory(root: Root) {
  type Sample = CliInventory & { rows: AgentSettings[]; issue?: string; hold?: boolean }
  const api = window.wwg as typeof window.wwg & { testInventory: (sample: Sample) => void; releaseInventory: () => void }
  const cli = { id:'codex', name:'Codex', command:'codex', args:[], preset:true, enabled:true, installed:true }
  const check = { state:'connected' as const, auth:'authenticated' as const, checkedAt:Date.now(), message:'이전 계정 연결', modelCount:5 }
  const snapshot: Sample = {
    rows:[cli], providers:[], candidates:[],
    installed:[{id:cli.id, installation:'installed', path:'/qa/codex', source:'npm', busy:false, update:true, uninstall:false, connection:check}],
    activity:{ total:1, results:[{id:cli.id,name:cli.name,...check}] },
  }
  const failures: string[] = []
  const show = async (visible: boolean) => {
    root.render(<div hidden={!visible}>
      <CliManager visible={visible} run={p=>void p} onAgents={noop} onRemoved={noop} onModels={noop} onAccounts={noop}/>
    </div>)
    await frame()
  }
  const click = (selector: string) => {
    const button = document.querySelector<HTMLButtonElement>(selector)
    button?.focus()
    button?.click()
  }
  const wait = async (selector: string) => {
    for (let i=0; i<30; i++) {
      if (document.querySelector(selector)) return
      await frame()
    }
    failures.push('요소 표시 대기 실패 · ' + selector)
  }
  api.testInventory(snapshot)
  await show(true)
  await wait('.cli-entry [data-auth=authenticated]')
  click('.cli-check-now')
  await wait('.cli-report')
  await wait('.cli-refresh:enabled')
  if (!document.activeElement?.matches('.cli-check-now')) failures.push('연결 확인 후 초점 유실')
  // 첫 번째 복귀의 파일 대조 응답이 늦게 와도 다음 복귀에서 확인한 프로필을 지우지 않는다.
  api.testInventory({...snapshot,hold:true,installed:[{...snapshot.installed[0],connection:undefined}],activity:{total:1,results:[]}})
  window.dispatchEvent(new Event('focus'))
  await frame()
  api.testInventory(snapshot)
  window.dispatchEvent(new Event('focus'))
  await frame()
  api.releaseInventory()
  await frame()
  if (!document.querySelector('.cli-entry [data-auth=authenticated]') || !document.querySelector('.cli-report'))
    failures.push('먼저 요청한 프로필 조회가 나중에 확인한 인증 상태를 지움')
  click('.cli-expand')
  await wait('.cli-evidence [data-auth=authenticated]')
  await show(false)
  api.testInventory({...snapshot,hold:true,issue:'검사 중 경로를 읽을 수 없습니다.'})
  await show(true)
  if (document.querySelector('[data-state=connected],[data-auth=authenticated],.cli-report') ||
      document.body.textContent?.includes('이전 계정 연결')) failures.push('프로필 변경 후 조회 중 이전 계정의 성공 표시')
  api.releaseInventory()
  await wait('.cli-manager [role=alert] button:enabled')
  if (document.querySelector('[data-state=connected],[data-auth=authenticated],.cli-report') ||
      document.body.textContent?.includes('이전 계정 연결')) failures.push('새 정보 조회 실패 뒤 이전 계정의 성공 표시')
  const login = { ...check, state:'login' as const, auth:'login' as const, message:'인증이 필요합니다.' }
  api.testInventory({...snapshot,installed:[{ ...snapshot.installed[0], connection:login }],activity:{total:0,results:[]}})
  click('.cli-manager [role=alert] button')
  await wait('.cli-connection[data-state=login]')
  if (!document.activeElement?.matches('.cli-refresh')) failures.push('재시도 성공 뒤 새로고침으로 초점 복귀 실패')
  if (document.querySelector('.cli-manager [role=alert], .cli-report, .cli-connection[data-state=connected]')) failures.push('재시도 후 이전 안내가 남음')

  const focusAfter = async (from: string, to: string, label: string) => {
    await wait(from)
    click(from)
    await frame()
    if (!document.activeElement?.matches(to)) failures.push(label + ' 뒤 초점 유실')
  }
  click('.cli-pick-all input')
  await focusAfter('.cli-batch > .quiet', '.cli-pick-all input', '선택 해제')
  click('.cli-summary [data-scope=busy]')
  await focusAfter('.cli-batch > .quiet', '.cli-filter select', '필터 초기화')
  click('.cli-summary [data-scope=busy]')
  await focusAfter('.cli-empty button', '.cli-filter select', '빈 결과에서 전체 보기')
  const add = '.cli-tools .button-primary'
  await focusAfter(add, '.cli-discovery-search input', '추가 화면 열기')
  const query = document.querySelector<HTMLInputElement>('.cli-discovery input')!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(query,'cli')
  query.dispatchEvent(new Event('input',{bubbles:true}))
  await focusAfter('.cli-discovery-search [aria-label="검색어 지우기"]', '.cli-discovery input', '설치 검색어 지우기')
  await focusAfter('.cli-management .quiet', add, '추가 목록에서 복귀')

  // 인증 만료가 5분보다 빠르면 백엔드가 먼저 해당 연결 결과만 철회한다.
  // 관리 결과를 닫았더라도 화면, 필터 수, 선택과 초점이 함께 갱신되어야 한다.
  api.testInventory(snapshot)
  click('.cli-check-now')
  await wait('.cli-entry [data-auth=authenticated]')
  await wait('.cli-report button')
  click('.cli-report button')
  const filter = document.querySelector<HTMLSelectElement>('.cli-filter select')!
  filter.value = 'authenticated'
  filter.dispatchEvent(new Event('change',{bubbles:true}))
  await frame()
  click('.cli-pick-all input')
  await frame()
  document.querySelector<HTMLButtonElement>('.cli-entry .cli-title')!.focus()
  api.testInventory({...snapshot,installed:[{...snapshot.installed[0],connection:undefined}],
    activity:{total:1,results:[],busyIds:[]}})
  const deadline = performance.now()+4200
  while (document.querySelector('.cli-entry') && performance.now() < deadline) await frame()
  if (document.querySelector('.cli-entry, .cli-report, .cli-batch-actions') || !filter.selectedOptions[0].textContent?.endsWith('· 0'))
    failures.push('인증 조기 만료 뒤 필터·선택에 남은 성공 결과')
  if (document.activeElement !== filter) failures.push('인증 조기 만료 후 상태 필터로 초점 복귀 실패')
  click('.cli-empty button')
  await wait('.cli-connection[data-state=unchecked]')
  return failures
}
