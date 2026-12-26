import { useId, useState } from 'react'
import { agentCatalog } from '../../shared/agent-catalog'
import { commandText, isCodexCli, type AgentSettings } from '../../shared/agents'
import type { CliActivity, CliCheck, CliInstallation, CliRequest } from '../../shared/cli'
import { Copy } from './Copy'
import { Glyph, type GlyphName } from './Mark'
import { errorText } from './chatLogic'

const initials: Record<string, string> = {
  claude: 'Cl', codex: 'Cx', deepseek: 'DS', opencode: 'OC', copilot: 'GH',
  antigravity: 'Ag', hermes: 'He', pi: 'Pi', omp: 'OM', muse: 'Mu',
}
const checks = {
  connected: ['checkCircle', '연결됨'], login: ['shield', '로그인 필요'], failed: ['alert', '연결 실패'],
  missing: ['downloadCli', '설치 필요'], adapter: ['alert', '본체 미확인'], unchecked: ['circle', '확인 전'],
  pending: ['activity', '확인 중…'],
} satisfies Record<string, [GlyphName, string]>

function checkedAt(time: number) {
  return new Date(time).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function Connection({ check, installed, adapterOnly, checking }: {
  check?: CliCheck; installed: boolean; adapterOnly: boolean; checking: boolean
}) {
  const state = checking ? 'pending' : !installed ? 'missing' : adapterOnly && !check ? 'adapter' : check?.state ?? 'unchecked'
  const [icon, label] = checks[state]
  const when = installed && check && !checking ? checkedAt(check.checkedAt) : undefined
  return <div className="cli-connection" data-state={state} title={when && '마지막 연결 확인 · ' + when}>
    <span><Glyph name={icon} size={14}/>{label}</span>
    {state === 'connected' && <small>{check?.modelCount ? '모델 ' + check.modelCount + '개' : '모델 목록 미제공'}</small>}
  </div>
}

function CodeLine({ label, text, reveal }: { label: string; text: string; reveal?: () => void }) {
  return <div className="cli-code"><span>{label}</span><code>{text}</code>
    {reveal && <button type="button" className="icon-button" title="Finder에서 보기" aria-label="Finder에서 보기" onClick={reveal}><Glyph name="folder" size={15}/></button>}
    <Copy icon text={() => text} label={label + ' 복사'}/>
  </div>
}

type Props = {
  cli: AgentSettings
  info?: CliInstallation
  adapterOnly: boolean
  pending: boolean
  activity: CliActivity
  selected: boolean
  onSelect: (value: boolean) => void
  onToggle: (enabled: boolean) => void
  onEdit: () => void
  onFind: () => void
  onModels?: () => void
  onAccounts: () => void
  manage: (...request: CliRequest) => void
}

export function CliRow({ cli, info, adapterOnly, pending, manage, onEdit, onToggle, activity, selected, onSelect, onFind, onModels, onAccounts }: Props) {
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const details = useId()
  const reveal = () => window.wwg.revealCli(cli.id).then(() => setError(''), err => setError(errorText(err)))
  const here = activity.currentId === cli.id
  const checking = here && activity.action === 'checkSelected'
  const recent = activity.results.find(r => r.id === cli.id)
  const check = cli.installed ? info?.connection : undefined
  const spec = agentCatalog.find(p => p.id === cli.id)
  const busy = !!info?.busy && !here
  const blocked = pending || busy
  const restriction = busy ? '이 하네스를 사용하는 작업이 끝나면 실행할 수 있습니다.' : undefined
  const login = check?.login ?? cli.login
  const name = cli.name
  const source = adapterOnly ? 'npx 어댑터 · 본체 미확인' : info?.runner ? info.runner + ' 실행 · 패키지 버전 고정' : !cli.installed ? cli.command :
    [info?.source, info?.package || (info?.path ?? cli.command).split('/').at(-1)].filter(Boolean).join(' · ')
  const longName = [name, info?.version, info?.path ?? cli.command].filter(Boolean).join(' · ')
  const issue = check && check.state !== 'connected'
  const updateFailed = recent?.state === 'failed' && check?.message !== recent.message
  const expanded = { 'aria-expanded': open, 'aria-controls': open ? details : undefined, onClick: () => setOpen(!open) }
  return <li className="cli-entry" data-enabled={cli.enabled} data-selected={selected} data-open={open}
    data-installed={cli.installed} data-id={cli.id} aria-label={name}>
    <div className="cli-entry-main">
      <input type="checkbox" aria-label={name + ' 선택'} checked={selected} disabled={!cli.installed || pending}
        onChange={e => onSelect(e.target.checked)} />
      <button type="button" className="cli-title" title={longName} {...expanded}>
        <span className="cli-symbol" aria-hidden="true">{Object.hasOwn(initials, cli.id) ? initials[cli.id] : <Glyph name="terminal" size={18}/>}</span>
        <span className="cli-lines">
          <span><b>{name}</b>{info?.version && <code title={info.version}>v{info.version}</code>}</span>
          <small>{busy && <em><span className="dot dot-running"/>작업 중</em>}<span>{source}</span></small>
        </span>
      </button>
      <Connection check={check} installed={cli.installed} adapterOnly={adapterOnly} checking={checking}/>
      <div className="cli-row-actions">
        {cli.installed ? <>
          <button type="button" className="button button-small cli-check-now" disabled={blocked}
            aria-label={name + ' 연결 확인'} title={restriction ?? '모델 목록을 새로 확인합니다. CLI에 빈 세션이 남을 수 있습니다.'}
            onClick={() => manage('checkSelected', [cli.id])}>
            {checking ? '확인 중…' : issue ? '다시 확인' : '연결 확인'}
          </button>
          {info?.update ? <button type="button" className="button button-small cli-upgrade" disabled={blocked}
            title={restriction ?? ['최신 버전 확인 및 업데이트', info.updateCommand].filter(Boolean).join(' · ')}
            aria-label={name + ' 업데이트'} onClick={() => manage('update',cli.id)}>
            {here && !checking ? '처리 중…' : '업데이트'}
          </button> : <button type="button" className="cli-manual" title={info?.note}
            aria-label={name + ' 설치 방식 보기'} {...expanded}>{adapterOnly ? '설치 안내' : '직접 관리'}</button>}
        </> : <>
          {spec && <a className="cli-install" href={spec.docs} target="_blank" rel="noreferrer">설치 안내 <Glyph name="arrowUpRight" size={12}/></a>}
          <button type="button" className="button button-small" disabled={blocked} onClick={onFind}>경로 찾기</button>
        </>}
      </div>
      <button type="button" className="cli-switch" role="switch" title={cli.enabled ? '새 대화에서 숨기기' : '새 대화에서 사용하기'} aria-label={name + ' 쓰기'}
        aria-checked={cli.enabled} disabled={pending || (!cli.enabled && !cli.installed)} onClick={()=>onToggle(!cli.enabled)}><span /></button>
      <button type="button" className="icon-button cli-expand" aria-label={name + ' 관리'} {...expanded}>
        <Glyph name={open ? 'chevronDown' : 'chevronRight'} size={15}/>
      </button>
    </div>
    {open && <div className="cli-entry-body" id={details}>
      <div className="cli-detail-heading">
        <strong>{name}</strong>{info?.version && <code>v{info.version}</code>}
        <span>{cli.preset ? '기본 항목' : '직접 추가'}</span>
        <span>{cli.enabled ? '새 대화에 표시' : '새 대화에서 숨김'}</span>
      </div>
      {check && <div className="cli-last-check" data-state={check.state}>
        <strong>마지막 연결 확인 · {checkedAt(check.checkedAt)}</strong>
        <span>{check.message}</span>
        {check.auth && <span title={check.authMessage}>{check.auth === 'authenticated' ? '인증 확인됨' : check.auth === 'login' ? '로그인 필요' : '인증 미확인'}</span>}
      </div>}
      {updateFailed && <p className="cli-error">{recent.message}</p>}
      <div className="cli-codes">
        <CodeLine label="실행 명령" text={commandText(cli)}/>
        {info?.path && <CodeLine label={info.runner ? '실행기 위치' : '설치 위치'} text={info.path} reveal={reveal}/>}
        {cli.installed && login && <CodeLine label="로그인 명령" text={login}/>}
        {info?.updateCommand && <CodeLine label="업데이트 명령" text={info.updateCommand}/>}
        {(!cli.installed || adapterOnly) && spec?.install && <CodeLine label="설치 명령" text={spec.install}/>}
      </div>
      {info?.note && <p>{info.note}</p>}
      {isCodexCli(cli) && <p>WWG에서 시작한 Codex 대화는 ChatGPT 앱의 로컬 대화 목록과 분리됩니다. 이미 표시된 기록은 그대로 남습니다.</p>}
      {(!cli.installed || adapterOnly) && spec && <p><a href={spec.docs} target="_blank" rel="noreferrer">설치 안내</a> · 설치를 마치면 새로고침하세요.</p>}
      {cli.id === 'pi' && <p>Pi 계정을 설정하려면 터미널에서 Pi CLI의 /login을 실행하세요.</p>}
      {busy && <p>{restriction}</p>}
      {error && <p className="cli-error" role="alert">{error}</p>}
      <div className="cli-item-actions">
        {onModels && <button type="button" className="button button-small" disabled={blocked} onClick={onModels}><Glyph name="cpu" size={13}/>모델 관리</button>}
        {['claude','deepseek','opencode','omp'].includes(cli.id) &&
          <button type="button" className="button button-small" disabled={pending} onClick={onAccounts}>계정 및 API 키</button>}
        {!cli.preset && <button type="button" className="button button-small" disabled={blocked} onClick={onEdit}>실행 설정 편집</button>}
        <span/>
        <button type="button" className="quiet" disabled={blocked} onClick={()=>manage('hide',cli.id)}>목록에서 제거</button>
        {info?.trash && <button type="button" className="quiet cli-remove" disabled={blocked} onClick={()=>manage('trash',cli.id)}>
          {info.trash==='link' ? '실행 링크 휴지통으로' : '실행 파일 휴지통으로'}
        </button>}
        {info?.uninstall && <button type="button" className="quiet cli-remove" disabled={blocked} onClick={()=>manage('uninstall',cli.id)}>Mac에서 제거</button>}
      </div>
    </div>}
  </li>
}
