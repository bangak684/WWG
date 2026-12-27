import type { Root } from 'react-dom/client'
import { DEFAULT_MODELS } from '../../src/shared/models'
import type { SessionView } from '../../src/shared/types'
import { applyLook } from '../../src/renderer/src/applyLook'
import { Chat } from '../../src/renderer/src/Chat'

const frame = () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
const noop = () => {}

// 실제 입력창의 앵커를 사용한다. 긴 모델 ID와 오류가 함께 있어도 목록과 닫기를 사용할 수 있어야 한다.
export async function checkPicker(root: Root, view: SessionView) {
  const failures: string[] = []
  const id = 'provider/' + 'model-experimental-'.repeat(9)
  const label = '회사 계정 · ' + id
  const models = ['기본 추론', '긴 추론 모델'].map((name,i) => ({
    value: id+i, displayName: id + ' · ' + name, supportsAutoMode:false,
  }))
  const providers = ['provider-a', 'provider-b'].map(provider => ({
    value: JSON.stringify([provider, 'model']), displayName: '같은 모델명', supportsAutoMode: false,
  }))
  const choices = [models[0], { ...models[0] }, models[1], ...providers]
  const cli = { agent:'deepseek', provider:null, value:'deepseek', label }
  const picks: string[] = []
  for (const [width, mode] of [[380,'dark'],[480,'light'],[720,'dark']] as const) {
    applyLook({theme:'wwg',mode})
    const v = { ...view, key:'qa-picker-'+width, agent:cli.agent, model:models[0].value, effort:'custom', effortChoices:[{value:'custom',displayName:id}] }
    root.render(<div className="app" style={{gridTemplateColumns: width+'px'}}>
      <Chat key={v.key} view={v} cli={label} model={v.model} title="긴 모델명" opening={{}} list={false} rail={false}
        findAt={0} notice={null} onToggleList={noop} onToggleRail={noop} onCloseFind={noop} onRewind={noop} onFork={noop}
        picker={{ clis:[cli], models:choices, settings:DEFAULT_MODELS, onManage:noop, onRemote:noop, onPick:async (_, model) => {
          picks.push(model)
          throw new Error('모델 변경 실패 · ' + id.repeat(3))
        } }}/>
    </div>)
    await frame()
    document.querySelector<HTMLButtonElement>('.composer-cli')!.click()
    await frame()
    const dialog = document.querySelector<HTMLDialogElement>('.cli-picker[open]')!
    const input = dialog.querySelector<HTMLInputElement>('input[role=combobox]')!
    const key = (key: string, extra: KeyboardEventInit = {}) =>
      input.dispatchEvent(new KeyboardEvent('keydown',{key,code:key,bubbles:true,cancelable:true,...extra}))
    const search = async (query: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,query)
      input.dispatchEvent(new Event('input',{bubbles:true}))
      await frame()
    }
    const inspect = (phase: string) => {
      const box = dialog.getBoundingClientRect()
      if (box.top < -1 || box.bottom > innerHeight + 1 || box.width > width + 1 ||
        dialog.scrollWidth > dialog.clientWidth+1 || dialog.scrollHeight > dialog.clientHeight+1) {
        failures.push([width,phase,'선택창',box.top,box.width,dialog.clientHeight,dialog.scrollHeight].join(' '))
      }
      for (const el of dialog.querySelectorAll<HTMLElement>('.cli-actions,.cli-actions button,.cli-remote,.cli-search,.cli-status,.cli-columns,.cli-picker ul')) {
        const rect = el.getBoundingClientRect()
        if (rect.top < box.top-1 || rect.bottom > box.bottom+1 || el.scrollWidth > el.clientWidth+1) failures.push([width,phase,el.className,rect.bottom-box.bottom].join(' '))
      }
    }
    inspect('열기')
    key('ArrowRight')
    await frame()
    key('ArrowDown')
    await frame()
    const next = document.getElementById(input.getAttribute('aria-activedescendant') ?? '')
    if (next?.title !== models[1].displayName) failures.push(width+' 중복 ID 뒤의 모델로 이동 불가')
    const end = next?.querySelector<HTMLElement>('.cli-choice-label > :last-child')
    if (!end?.textContent?.includes('긴 추론 모델') || end.clientWidth+1 < end.scrollWidth || next?.getAttribute('aria-label') !== next?.title)
      failures.push(width+' 긴 이름의 구분 부분이나 접근성 이름이 잘림')
    await search('같은 모델명')
    const names = [...dialog.querySelectorAll<HTMLElement>('#pick-model li')].map(li => li.textContent ?? '')
    if (names.length !== 2 || !names[0].includes('provider-a') || !names[1].includes('provider-b')) failures.push(width+' 이름이 같은 서로 다른 모델을 구별할 수 없음')
    key('ArrowRight')
    await frame()
    key('ArrowDown')
    await frame()
    key('Enter')
    await frame()
    if (picks.length !== 1 || picks.pop() !== providers[1].value) failures.push(width+' 표시 이름과 실제 모델 ID 불일치')
    await search('없는모델')
    if (input.getAttribute('aria-activedescendant') || !dialog.textContent?.includes('찾은 CLI나 모델이 없습니다')) failures.push(width+' 검색 빈 상태')
    await search('긴 추론 모델'.normalize('NFD'))
    if (dialog.querySelectorAll('#pick-model li').length !== 1) failures.push(width+' 한글 정규화 검색')
    await search('긴 추론 모델')
    key('ArrowRight')
    await frame()
    const focused = document.getElementById(input.getAttribute('aria-activedescendant') ?? '')
    if (focused?.title !== models[1].displayName) failures.push(width+' 현재 모델의 전체 이름 누락')
    key('Enter',{isComposing:true})
    key('Enter',{repeat:true})
    await frame()
    if (picks.length) failures.push(width+' 조합 중·반복 Enter로 모델 변경')
    picks.length = 0
    key('Enter')
    await frame()
    if (picks.length !== 1 || picks.pop() !== models[1].value || !dialog.querySelector('[role=alert]')) failures.push(width+' 모델 변경 오류 안내')
    inspect('오류')
    key('Escape')
    await frame()
    if (dialog.open || !document.activeElement?.matches('.composer textarea')) failures.push(width+' 닫기와 초점 복귀')
  }
  return failures
}
