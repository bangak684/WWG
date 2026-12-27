import { useId, useState } from 'react'
import { agentCatalog } from '../../shared/agent-catalog'
import { commandText, isCodexCli, type AgentSettings } from '../../shared/agents'
import type { CliActivity, CliInstallation, CliRequest } from '../../shared/cli'
import type { CliStatus } from './cliStatus'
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
  unavailable: ['alert', '실행 불가'], pending: ['activity', '확인 중…'],
} satisfies Record<string, [GlyphName, string]>

function checkedAt(time: number) {
  return new Date(time).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

const authLabels = { authenticated: '인증 확인됨', login: '로그인 필요', unknown: '인증 미확인' }
const versionLabels = { cli: 'CLI 응답', package: '패키지 정보', path: '설치 경로' }

function Connection({ status, checking }: { status: CliStatus; checking: boolean }) {
  const { check, auth, runnable, adapterOnly, installation } = status
  const state = checking ? 'pending' : installation === 'missing' ? 'missing' : !runnable ? 'unavailable'
    : adapterOnly && !check ? 'adapter' : check?.state ?? 'unchecked'
  const [icon, label] = checks[state]
  const when = check && !checking ? checkedAt(check.checkedAt) : undefined
  return <div className="cli-connection" data-state={state} title={when && '마지막 연결 확인 · ' + when}>
    <span><Glyph name={icon} size={14}/>{label}</span>
    {when && state !== 'login' && <small data-auth={auth}>{authLabels[auth]}</small>}
    {state === 'connected' && <small>{check?.modelCount ? '모델 ' + check.modelCount + '개' : '모델 목록 미제공'}</small>}
  </div>
}

export function CliEvidence({ status, info }: { status: CliStatus; info?: CliInstallation }) {
  const { check, auth, version, installed, runner } = status
  const source = info?.versionSource && versionLabels[info.versionSource]
  const installation = installed ? '본체 설치됨' : runner ? (info?.runner ?? '공용') + ' 실행기만 확인' : '본체 미확인'
  return <dl className="cli-evidence">
    <div><dt>설치 상태</dt><dd>{installation}{installed && info?.source && ' · ' + info.source}</dd></div>
    <div><dt>본체 버전</dt><dd>{version ? <><code>v{version}</code> · {source ?? '출처 미확인'}</> : '미확인'}
      {info?.versionIssue && <span>{info.versionIssue}</span>}</dd></div>
    {check && <>
      <div className="cli-last-check" data-state={check.state}>
        <dt>연결 확인</dt><dd><strong>{checks[check.state][1]}</strong> · {checkedAt(check.checkedAt)}
          <span>{check.message}</span></dd>
      </div>
      <div data-auth={auth}><dt>인증 상태</dt><dd>{authLabels[auth]}
        {check.authMessage && <span>{check.authMessage}</span>}</dd></div>
    </>}
  </dl>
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
  status: CliStatus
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

export function CliRow({ cli, info, status, pending, manage, onEdit, onToggle, activity, selected, onSelect, onFind, onModels, onAccounts }: Props) {
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const details = useId()
  const reveal = () => window.wwg.revealCli(cli.id).then(() => setError(''), err => setError(errorText(err)))
  const here = activity.currentId === cli.id
  const checking = here && activity.action === 'checkSelected'
  const recent = activity.results.find(r => r.id === cli.id)
  const { check, version, installed, runnable, runner, adapterOnly, managed } = status
  const spec = agentCatalog.find(p => p.id === cli.id)
  const busy = !!info?.busy && !here
  const blocked = pending || busy
  const restriction = busy ? '이 하네스를 사용하는 작업이 끝나면 실행할 수 있습니다.' : undefined
  const login = check?.login ?? cli.login
  const name = cli.name
  const source = adapterOnly ? 'npx 어댑터 · 본체 미확인' : runner ? (info?.runner ?? '공용') + ' 실행기 · 본체 미확인' : !installed ? cli.command :
    [info?.source, info?.package || (info?.path ?? cli.command).split('/').at(-1)].filter(Boolean).join(' · ')
  const longName = [name, version, info?.path ?? cli.command].filter(Boolean).join(' · ')
  const issue = check && check.state !== 'connected'
  const updateFailed = recent?.state === 'failed' && check?.message !== recent.message
  const expanded = { 'aria-expanded': open, 'aria-controls': open ? details : undefined, onClick: () => setOpen(!open) }
  return <li className="cli-entry" data-enabled={cli.enabled} data-selected={selected} data-open={open}
    data-installed={installed} data-installation={status.installation} data-id={cli.id} aria-label={name}>
    <div className="cli-entry-main">
      <input type="checkbox" aria-label={name + ' 선택'} checked={selected} disabled={!runnable || pending}
        onChange={e => onSelect(e.target.checked)} />
      <button type="button" className="cli-title" title={longName} {...expanded}>
        <span className="cli-symbol" aria-hidden="true">{Object.hasOwn(initials, cli.id) ? initials[cli.id] : <Glyph name="terminal" size={18}/>}</span>
        <span className="cli-lines">
          <span><b>{name}</b>{version ? <code title={version}>v{version}</code> :
            installed && <span className="cli-no-version" title={info?.versionIssue}>버전 미확인</span>}</span>
          <small>{busy && <em><span className="dot dot-running"/>작업 중</em>}<span>{source}</span></small>
        </span>
      </button>
      <Connection status={status} checking={checking}/>
      <div className="cli-row-actions">
        {runnable ? <>
          <button type="button" className="button button-small cli-check-now" disabled={blocked}
            aria-label={name + ' 연결 확인'} title={restriction ?? '모델 목록을 새로 확인합니다. CLI에 빈 세션이 남을 수 있습니다.'}
            onClick={() => manage('checkSelected', [cli.id])}>
            {checking ? '확인 중…' : issue ? '다시 확인' : '연결 확인'}
          </button>
          {managed ? <button type="button" className="button button-small cli-upgrade" disabled={blocked}
            title={restriction ?? ['최신 버전 확인 및 업데이트', info?.updateCommand].filter(Boolean).join(' · ')}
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
        aria-checked={cli.enabled} disabled={pending || (!cli.enabled && !runnable)} onClick={()=>onToggle(!cli.enabled)}><span /></button>
      <button type="button" className="icon-button cli-expand" aria-label={name + ' 관리'} {...expanded}>
        <Glyph name={open ? 'chevronDown' : 'chevronRight'} size={15}/>
      </button>
    </div>
    {open && <div className="cli-entry-body" id={details}>
      <div className="cli-detail-heading">
        <strong>{name}</strong>
        <span>{cli.preset ? '기본 항목' : '직접 추가'}</span>
        <span>{cli.enabled ? '새 대화에 표시' : '새 대화에서 숨김'}</span>
      </div>
      <CliEvidence status={status} info={info}/>
      {updateFailed && <p className="cli-error">{recent.message}</p>}
      <div className="cli-codes">
        <CodeLine label="실행 명령" text={commandText(cli)}/>
        {info?.path && <CodeLine label={runner ? '실행기 위치' : installed ? '설치 위치' : '발견한 경로'} text={info.path} reveal={reveal}/>}
        {runnable && login && <CodeLine label="로그인 명령" text={login}/>}
        {managed && info?.updateCommand && <CodeLine label="업데이트 명령" text={info.updateCommand}/>}
        {(!runnable || adapterOnly) && spec?.install && <CodeLine label="설치 명령" text={spec.install}/>}
      </div>
      {info?.note && info.note !== info.versionIssue && <p>{info.note}</p>}
      {isCodexCli(cli) && <p>WWG에서 시작한 Codex 대화는 ChatGPT 앱의 로컬 대화 목록과 분리됩니다. 이미 표시된 기록은 그대로 남습니다.</p>}
      {(!runnable || adapterOnly) && spec && <p><a href={spec.docs} target="_blank" rel="noreferrer">설치 안내</a> · 설치를 마치면 새로고침하세요.</p>}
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
        {installed && info?.trash && <button type="button" className="quiet cli-remove" disabled={blocked} onClick={()=>manage('trash',cli.id)}>
          {info.trash==='link' ? '실행 링크 휴지통으로' : '실행 파일 휴지통으로'}
        </button>}
        {installed && info?.uninstall && <button type="button" className="quiet cli-remove" disabled={blocked} onClick={()=>manage('uninstall',cli.id)}>Mac에서 제거</button>}
      </div>
    </div>}
  </li>
}
