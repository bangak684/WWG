import { useCallback, useEffect, useRef, useState } from 'react'
import { agentCatalog } from '../../shared/agent-catalog'
import { commandText, type AgentInput, type AgentSettings } from '../../shared/agents'
import type { CliRequest, CliActivity, CliCandidate, CliInstallation, CliInventory, CliResult, ProviderCandidate } from '../../shared/cli'
import type { AgentChoice } from '../../shared/types'
import { CliForm } from './CliForm'
import { allClis, cliList, CliSelection, type CliFilter } from './CliSelection'
import { Copy } from './Copy'
import { Glyph } from './Mark'
import { errorText } from './chatLogic'
import './cli-manager.css'

type Manage = (...request: CliRequest) => void
type Page = 'list' | 'discover' | { input?: AgentInput; previous: 'list' | 'discover' }
type Props = { onAgents: (choices: AgentChoice[]) => void; onRemoved: () => void; run: (work: Promise<unknown>) => void }
const states: Record<CliResult['state'], string> = {
  updated: '업데이트 완료', current: '변경 없음', skipped: '건너뜀', removed: '제거 완료',
  failed: '실패', canceled: '취소', restored: '추가 완료',
  connected: '연결됨', login: '로그인 필요',
}

function Result({ result }: { result: CliResult }) {
  return <><b>{result.name} · {states[result.state]}</b> {result.message}
    {result.login && <div><code>{result.login}</code> <Copy text={() => result.login!} label="로그인 명령 복사" /></div>}
  </>
}

function Activity({ status, dismiss }: { status: CliActivity; dismiss: () => void }) {
  if (!status.action && !status.results.length) return null
  const results = status.results
  const issues = results.some(r => r.state === 'failed' || r.state === 'login')
  const counts = new Map<CliResult['state'], number>()
  for (const { state } of results) counts.set(state, (counts.get(state) ?? 0) + 1)
  return (
    <div className="cli-activity" role="status" data-issues={issues}>
      {status.action ? <>
        <span>{status.current ? status.current + ' · ' + (status.phase ?? '처리 중') + '…' : '관리할 항목 확인 중…'}</span>
        <progress value={results.length} max={status.total || 1} />
        <span>{results.length} / {status.total}</span>
      </> : <>
        {results.length === 1
          ? <div><Result result={results[0]} /></div>
          : <details>
              <summary>전체 {results.length}개 · {Array.from(counts, ([state, n]) => states[state] + ' ' + n).join(' · ')}</summary>
              <ul>{results.map(r => <li key={r.id} data-state={r.state}><Result result={r} /></li>)}</ul>
            </details>}
        <button type="button" className="icon-button" aria-label="관리 결과 닫기" onClick={dismiss}><Glyph name="close" size={14}/></button>
      </>}
    </div>
  )
}

function Catalog({ providers, rows, query, pending, onPick }: {
  providers: ProviderCandidate[]; rows: AgentSettings[]; query: string; pending: boolean; onPick: (item: CliCandidate) => void
}) {
  const [scope,setScope] = useState('all')
  const search = query.trim().toLowerCase()
  const entries = providers.map(item => {
    const spec = agentCatalog.find(p => p.id === item.catalogId)!
    const row = rows.find(c => c.id === item.registered)
    const used = row?.enabled && item.path && !item.connectPath
    const kind = !item.path ? 'missing' : item.runner ? 'runner' : 'local'
    const status = item.hidden ? '숨김' : !item.path ? '설치 필요'
      : item.runner ? item.runner + ' 실행' : used ? '사용 중' : '설치됨'
    const rank = used ? 4 : item.path && !item.runner ? 0 : item.runner ? 1 : 2
    return { item, spec, used, kind, status, rank }
  }).filter(({item,spec,kind}) => (scope === 'all' || scope === kind) &&
    [item.name,spec.command,spec.id,...item.args].some(s => s.toLowerCase().includes(search)))
    .sort((a,b) => a.rank - b.rank || a.item.name.localeCompare(b.item.name))
  return <>
    <div className="cli-provider-filter">
      <select aria-label="프로바이더 상태" className="settings-select" value={scope} onChange={e=>setScope(e.target.value)}>
        <option value="all">전체</option><option value="local">설치됨</option>
        <option value="runner">npx · uvx</option><option value="missing">설치 필요</option>
      </select>
      <span>{entries.length}개 · 사용 중인 항목은 아래에 표시됩니다</span>
    </div>
    <p>설치된 CLI를 우선합니다. npx·uvx 항목은 추가한 뒤 처음 연결하거나 모델을 조회할 때 패키지를 받을 수 있습니다.</p>
    <ul className="cli-options cli-directory">
      {entries.map(({item:c, spec, used, status}) => <li key={spec.id} className="cli-option">
        <div>
          <strong>{c.name}</strong><span>{status}</span>
          <code title={commandText(c)}>{c.path ? commandText(c) : spec.install ?? commandText(spec)}</code>
          {spec.id === 'pi' && <small>Oh My Pi와 별개입니다. Pi 계정 설정을 공유하는 pi-acp가 필요합니다.</small>}
          {spec.id === 'agoragentic-acp' && <small>외부 유료 서비스를 제공하는 에이전트입니다.</small>}
        </div>
        {(!c.path && !c.hidden ? <a href={spec.docs} target="_blank" rel="noreferrer">설치 안내</a> :
          <button type="button" className="button button-small" disabled={pending || !!used} onClick={()=>onPick(c)}>
            {c.hidden ? '다시 추가' : c.connectPath ? '경로 연결' : used ? '사용 중' : c.registered ? '사용하기' : '추가'}
          </button>)}
      </li>)}
    </ul>
    {!entries.length && <p className="cli-empty">일치하는 프로바이더가 없습니다. 다른 조건으로 검색하거나 직접 입력하세요.</p>}
  </>
}

function Discovery({ rows, candidates, providers, pending, query, onQuery, onPick, manual }: {
  rows: AgentSettings[]; candidates: CliCandidate[]; providers: ProviderCandidate[]; pending: boolean; query: string; onQuery: (s: string)=>void
  onPick: (row: CliCandidate) => void; manual: () => void
}) {
  const [catalog,setCatalog] = useState(true)
  const find = query.trim().toLowerCase()
  const list = candidates.filter(c=> !find || [c.name,c.command,c.path].some(x=>x?.toLowerCase().includes(find)))
  const render = (c: CliCandidate) => {
    const existing = rows.find(r => r.id === c.registered)
    const disabled = !!existing?.enabled && !c.connectPath
    return (
      <li key={c.registered ?? c.command} className="cli-option">
        <div>
          <strong>{c.name}</strong>
          <span>{c.hidden ? '목록에서 제거됨' : c.manual ? 'ACP 인자 확인 필요' : c.args.join(' ')}</span>
          <code title={c.path ?? c.command}>{c.path ?? c.command + ' · 설치되지 않음'}</code>
        </div>
        <button type="button" className="button button-small" disabled={pending || disabled} onClick={()=>onPick(c)}>
          {c.hidden ? '다시 추가' : c.connectPath ? '경로 연결' : disabled ? '사용 중' : existing ? '사용하기' : c.manual ? '인자 설정' : '추가'}
        </button>
      </li>
    )
  }
  const available = list.filter(c => c.hidden || c.connectPath || !c.registered || !rows.find(r=>r.id===c.registered)?.enabled)
  const registered = list.filter(c => !available.includes(c))
  return <div className="cli-discovery">
    <div className="cli-discovery-head">
      <button type="button" className="quiet" aria-pressed={catalog} onClick={()=>setCatalog(true)}>프로바이더 {providers.length}</button>
      <button type="button" className="quiet" aria-pressed={!catalog} onClick={()=>setCatalog(false)}>이 Mac에서 찾기</button>
      <button type="button" className="quiet" disabled={pending} onClick={manual}>직접 입력</button>
    </div>
    <label className="cli-discovery-search">
      <Glyph name="search" size={15} />
      <input type="text" autoFocus aria-label={catalog ? '프로바이더 검색' : '설치된 CLI 찾기'} placeholder="이름 또는 명령어로 검색" autoComplete="off" maxLength={80} spellCheck={false}
        value={query} onChange={e => onQuery(e.target.value)} />
      {query && <button type="button" className="icon-button" aria-label="검색어 지우기" onClick={()=>onQuery('')}><Glyph name="close" size={13}/></button>}
    </label>
    {catalog ? <Catalog providers={providers} rows={rows} query={query} pending={pending} onPick={onPick} /> : <>
    <p>실행 경로에서 ACP 호환 후보를 찾습니다. 검색하는 동안 프로그램은 실행하지 않습니다.</p>
    <ul className="cli-options">
      {available.map(render)}
      {(!available.length || find) && registered.map(render)}
    </ul>
    {!list.length && <p className="cli-empty">일치하는 CLI가 없습니다. 실행 파일 경로와 ACP 인자를 직접 입력할 수 있습니다.</p>}
    {!!available.length && !find && !!registered.length && <details>
      <summary>이미 사용 중인 CLI {registered.length}개</summary>
      <ul className="cli-options">{registered.map(render)}</ul>
    </details>}
    </>}
  </div>
}

function CliRow({ cli, info, pending, manage, onEdit, onToggle, activity, selected, onSelect }: {
  cli: AgentSettings; info?: CliInstallation; pending: boolean; manage: Manage; onEdit: () => void
  onToggle: (enabled: boolean) => void; activity: CliActivity; selected: boolean; onSelect?: (value: boolean) => void
}) {
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const reveal = () => window.wwg.revealCli(cli.id).then(() => setError(''), err => setError(errorText(err)))
  const here = activity.currentId === cli.id
  const checking = here && activity.action === 'checkSelected'
  const result = activity.results.find(r => r.id === cli.id)
  const spec = agentCatalog.find(p => p.id === cli.id)
  const restriction = info?.busy ? '작업이 끝나면 새로고침하세요.' : !info?.update ? info?.note : undefined
  return <li className="cli-entry" data-enabled={cli.enabled} data-selected={selected} data-id={cli.id} aria-label={cli.name}>
    <div className="cli-entry-main">
      {onSelect && <input type="checkbox" aria-label={cli.name + ' 선택'} checked={selected} disabled={!cli.installed || pending}
        onChange={e => onSelect(e.target.checked)} />}
      <button type="button" className="cli-title" aria-expanded={open} onClick={()=>setOpen(!open)}>
        <span className="cli-symbol"><Glyph name="terminal" size={16}/></span>
        <span className="cli-lines">
          <span><b>{cli.name}</b>{info?.version && <code>{info.version}</code>}
            {checking ? <small>연결 확인 중…</small> : result && <small className="cli-outcome" data-state={result.state} title={result.message}>
              {states[result.state]}{!!result.modelCount && ' · ' + result.message}
            </small>}
          </span>
          <small>{[cli.installed ? (info?.path ? info.source : '어댑터 연결') : '명령 없음', info?.busy && !here ? '작업 중' : null, info?.package].filter(Boolean).join(' · ')}</small>
        </span>
      </button>
      <div className="cli-buttons">
        <button type="button" className="button button-small cli-upgrade" disabled={pending || !info?.update || info.busy} title={restriction || info?.updateCommand || info?.path || undefined}
          aria-label={cli.name + ' 업데이트'} onClick={()=>manage('update',cli.id)}>
          {here && !checking ? '처리 중…' : '업데이트'}
        </button>
        <button type="button" className="cli-switch" role="switch" title={cli.enabled ? '새 대화에서 숨기기' : '새 대화에서 사용하기'} aria-label={cli.name + ' 쓰기'}
          aria-checked={cli.enabled} disabled={pending || (!cli.enabled && !cli.installed)} onClick={()=>onToggle(!cli.enabled)}><span /></button>
        <button type="button" className="icon-button" aria-label={cli.name + ' 관리'} aria-expanded={open} onClick={()=>setOpen(!open)}>
          <Glyph name={open ? 'chevronDown' : 'more'} size={16}/>
        </button>
      </div>
    </div>
    {open && <div className="cli-entry-body">
      <div className="cli-code"><span>실행 명령</span><code>{commandText(cli)}</code><Copy icon text={()=>commandText(cli)} label="실행 명령 복사"/></div>
      {info?.path && <div className="cli-code"><span>설치 위치</span><code>{info.path}</code><button type="button" className="icon-button" title="Finder에서 보기" aria-label="Finder에서 보기" onClick={reveal}><Glyph name="folder" size={14}/></button><Copy icon text={()=>info.path!} label="경로 복사"/></div>}
      {info?.updateCommand && <div className="cli-code"><span>업데이트 명령</span><code>{info.updateCommand}</code><Copy icon text={()=>info.updateCommand!} label="업데이트 명령 복사"/></div>}
      {info?.note && <p>{info.note}</p>}
      {!cli.installed && spec?.install && <div className="cli-code"><span>설치 명령</span><code>{spec.install}</code><Copy icon text={()=>spec.install!} label="설치 명령 복사"/></div>}
      {!cli.installed && spec && <p><a href={spec.docs} target="_blank" rel="noreferrer">설치 안내</a> · 설치를 마치면 위의 새로고침을 누르세요.</p>}
      {cli.id === 'pi' && <p>Pi의 ACP 어댑터를 사용합니다. 계정을 설정하려면 Pi CLI에서 /login을 실행하세요.</p>}
      <p>연결을 확인하면 CLI에 빈 세션이 남을 수 있습니다.</p>
      <div className="cli-item-actions">
        <button type="button" className="button button-small" disabled={pending || !cli.installed || info?.busy} onClick={()=>manage('checkSelected', [cli.id])}>{checking ? '확인 중…' : '연결 확인'}</button>
        {!cli.preset && <button type="button" className="button button-small" disabled={pending || info?.busy} onClick={onEdit}>편집</button>}
        <span/>
        <button type="button" className="quiet" disabled={pending || info?.busy} onClick={()=>manage('hide',cli.id)}>목록에서 제거</button>
        {info?.trash && <button type="button" className="quiet cli-remove" disabled={pending || info.busy} onClick={()=>manage('trash',cli.id)}>
          {info.trash==='link' ? '실행 링크 휴지통으로' : '실행 파일 휴지통으로'}
        </button>}
        {info?.uninstall && <button type="button" className="quiet cli-remove" disabled={pending || info?.busy} onClick={()=>manage('uninstall',cli.id)}>Mac에서 제거</button>}
      </div>
      {result && <div className="cli-result"><Result result={result} /></div>}
      {error && <div className="notice notice-error" role="alert">{error}</div>}
    </div>}
  </li>
}

export function CliManager({ onAgents, onRemoved, run }: Props) {
  const [rows,setRows] = useState<AgentSettings[]>([])
  const [inventory,setInventory] = useState<CliInventory>()
  const [activity,setActivity] = useState<CliActivity>({total:0,results:[]})
  const [pending,setPending] = useState(false)
  const [page,setPage] = useState<Page>('list')
  const [query,setQuery] = useState('')
  const [filter,setFilter] = useState<CliFilter>(allClis)
  const [selected,setSelected] = useState<string[]>([])
  const [feedback,setFeedback] = useState('')
  const count = useRef(0)
  const area = useRef<HTMLElement>(null)
  const refresh = useCallback(async () => {
    const seq = ++count.current
    const [fresh, snapshot] = await Promise.all([window.wwg.agentSettings(), window.wwg.cliInventory()])
    const enabled = await window.wwg.agents()
    if (count.current !== seq) return
    setRows(fresh)
    setInventory(snapshot)
    setActivity(snapshot.activity)
    onAgents(enabled)
  }, [onAgents])
  useEffect(() => { run(refresh()) }, [refresh, run])

  const active = pending || !!activity.action
  useEffect(()=>{
    if (!active) return
    let stop = false
    const timer = setInterval(()=>{
      window.wwg.cliActivity().then(state => {
        if (stop) return
        if (state.action) setActivity(state)
        else if (!pending) { clearInterval(timer); run(refresh()) }
      }).catch(()=>clearInterval(timer))
    },450)
    return ()=>{ stop = true; clearInterval(timer) }
  },[active,pending,refresh,run])
  useEffect(()=>{
    if (page !== 'discover' || active) return
    let stop = false
    const timer = setTimeout(()=>run(window.wwg.cliInventory(query).then(s=>{if(!stop)setInventory(s)})),180)
    return ()=>{stop = true;clearTimeout(timer)}
  },[query,page,active,run])

  const show = (next: Page) => {
    setPage(next)
    setQuery('')
    setSelected([])
    setFilter(allClis)
    if (next !== 'list') setFeedback('')
    area.current?.scrollIntoView({block:'nearest'})
  }
  const track = async (work:()=>Promise<void>) => {
    if (active) return
    setPending(true)
    setFeedback('')
    try { await work() } finally { setPending(false) }
  }
  const manage: Manage = (...request) => run(track(async () => {
    const done = await window.wwg.manageCli(...request)
    setActivity(done)
    if (done.results.some(r=>r.state==='removed')) onRemoved()
    if (done.results.some(r=>r.state==='restored')) show('list')
    await refresh()
  }))
  const enable = (target: AgentSettings | string[], value: boolean) => run(track(async () => {
    await window.wwg.setAgentEnabled(Array.isArray(target) ? target : target.id, value)
    setSelected([])
    await refresh()
    setActivity({total:0,results:[]})
    if (Array.isArray(target)) {
      setFeedback('새 대화에서 하네스 ' + target.length + '개를 ' + (value ? '켰습니다.' : '껐습니다.'))
    } else if (page==='discover') {
      show('list')
      setFeedback('새 대화에서 ' + target.name + ' 선택이 가능합니다.')
    }
  }))
  const save = (input: AgentInput) => track(async () => {
    const { id, name, command, args } = input
    if (!await window.wwg.saveAgent({id,name,command,args})) return
    show('list')
    await refresh()
    setActivity({total:0,results:[]})
    setFeedback(name + (id ? ' 설정을 저장했습니다.' : ' 추가 완료 · 관리 메뉴에서 연결을 확인할 수 있습니다.'))
  })
  const pick = (c: CliCandidate) => {
    if (c.hidden && c.presetId) return manage('restore', c.presetId)
    if (c.connectPath && c.registered) return manage('connect',c.registered)
    const row = rows.find(r=>r.id===c.registered)
    if (row) return enable(row,true)
    if (c.manual) return show({input:c, previous:'discover'})
    run(save(c))
  }
  const installed = inventory?.installed ?? []
  const managed = installed.filter(i=>i.update && !i.busy).length
  const list = cliList(rows, installed, filter, selected)
  const changeFilter = (next: CliFilter) => { setFilter(next); setSelected([]) }
  const editable = typeof page === 'object'
  return <section className="other-clis cli-manager" aria-label="CLI 관리" ref={area}>
    <div className="cli-management">
      <span className="cli-numbers">{!inventory ? '설치 정보 확인 중…' : '설치 '+rows.filter(c=>c.installed).length+'개 · 사용 '+rows.filter(c=>c.enabled).length+'개'}</span>
      <div className="cli-tools">
        <button type="button" className="icon-button" aria-label="CLI 새로고침" title="설치 상태 다시 확인" disabled={active} onClick={()=>{ setSelected([]); run(track(refresh)) }}><Glyph name="refreshCli" size={15}/></button>
        {page === 'list' && !list.filtered && !list.chosen.length && <button type="button" className="button cli-all" disabled={active || !managed} title={'작업 중인 항목과 직접 관리하는 항목은 건너뜁니다. 현재 '+managed+'개를 확인할 수 있습니다.'}
          onClick={()=>manage('updateAll')}><Glyph name="downloadCli" size={14}/>모두 업데이트</button>}
        <button type="button" className={'button '+(page==='list'?'button-primary':'')} disabled={active}
          aria-expanded={page!=='list'} onClick={()=>show(page==='list'?'discover':'list')}>
          <Glyph name={page==='list'?'plus':'close'} size={14}/>{page==='list'?'CLI 추가':'닫기'}
        </button>
      </div>
    </div>
    {page === 'list' && !!rows.length && <CliSelection list={list} filter={filter} pending={active}
      onSelect={setSelected} onFilter={changeFilter} onEnable={enable} manage={manage}/>}
    <Activity status={activity} dismiss={()=>setActivity({total:0,results:[]})}/>
    {feedback && <div className="cli-activity" role="status">{feedback}</div>}
    {page==='discover' && <Discovery rows={rows} providers={inventory?.providers ?? []} query={query} onQuery={setQuery} candidates={inventory?.candidates ?? []}
      pending={active} onPick={pick} manual={()=>show({previous:'discover'})}/>}
    {editable && <div className="cli-discovery">
      <h2>{page.input?.id?'CLI 편집':'직접 입력'}</h2>
      <CliForm key={page.input?.command ?? 'new'} initial={page.input} onSave={save} onCancel={()=>show(page.previous)}/>
    </div>}
    {!editable && <ul className="cli-entries">
      {list.visible.map(({cli,info})=>{
        return <CliRow key={JSON.stringify([cli.id,cli.command,cli.args,info?.version])} cli={cli} info={info} pending={active} activity={activity} manage={manage}
          selected={cli.installed && selected.includes(cli.id)}
          onSelect={page === 'list' ? value => setSelected(prev => value ? [...prev, cli.id] : prev.filter(id => id !== cli.id)) : undefined}
          onEdit={()=>show({input:cli,previous:'list'})} onToggle={v=>enable(cli,v)}/>
      })}
    </ul>}
    {page === 'list' && !!rows.length && !list.visible.length && <div className="cli-empty">
      조건에 맞는 하네스가 없습니다. <button type="button" className="button button-small" onClick={() => changeFilter(allClis)}>필터 초기화</button>
    </div>}
    {!editable && !!inventory && !rows.length && <p className="cli-empty">등록한 CLI가 없습니다. ‘CLI 추가’에서 내 Mac의 CLI를 선택하세요.</p>}
    <p className="cli-help">왼쪽 체크박스로 여러 하네스를 선택합니다. 오른쪽 스위치로 새 대화에 표시할 항목을 고릅니다. 이름을 누르면 설치 위치와 업데이트 명령을 볼 수 있습니다.</p>
  </section>
}
