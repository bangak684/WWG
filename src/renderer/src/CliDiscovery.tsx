import { useState } from 'react'
import { agentCatalog } from '../../shared/agent-catalog'
import { commandText, type AgentSettings } from '../../shared/agents'
import type { CliCandidate, ProviderCandidate } from '../../shared/cli'
import { Glyph } from './Mark'

function Catalog({ providers, rows, query, pending, onPick }: {
  providers: ProviderCandidate[]; rows: AgentSettings[]; query: string; pending: boolean; onPick: (item: CliCandidate) => void
}) {
  const [scope,setScope] = useState('all')
  const search = query.trim().normalize('NFC').toLowerCase()
  const entries = providers.map(item => {
    const spec = agentCatalog.find(p => p.id === item.catalogId)!
    const row = rows.find(c => c.id === item.registered)
    const used = row?.enabled && item.path && !item.connectPath
    const kind = !item.path ? 'missing' : item.runner ? 'runner' : 'local'
    const status = item.hidden ? '숨김' : !item.path ? '설치 필요'
      : item.runner ? item.runner + ' 실행' : used ? '켜짐' : '설치됨'
    const rank = used ? 4 : item.path && !item.runner ? 0 : item.runner ? 1 : 2
    return { item, spec, used, kind, status, rank }
  }).filter(({item,spec,kind}) => (scope === 'all' || scope === kind) &&
    [item.name,spec.command,spec.id,...item.args].some(s => s.normalize('NFC').toLowerCase().includes(search)))
    .sort((a,b) => a.rank - b.rank || a.item.name.localeCompare(b.item.name))
  return <>
    <div className="cli-provider-filter">
      <select aria-label="지원 목록 상태" className="settings-select" value={scope} onChange={e=>setScope(e.target.value)}>
        <option value="all">전체</option><option value="local">설치됨</option>
        <option value="runner">npx · uvx</option><option value="missing">설치 필요</option>
      </select>
      <span>{entries.length}개 · 켜진 항목은 아래에 표시됩니다</span>
    </div>
    <p>설치된 CLI를 우선합니다. npx·uvx 항목은 추가한 뒤 처음 연결하거나 모델을 조회할 때 패키지를 받을 수 있습니다.</p>
    <ul className="cli-options cli-directory" aria-label="지원 하네스">
      {entries.map(({item:c, spec, used, status}) => <li key={spec.id} className="cli-option">
        <div>
          <strong>{c.name}</strong><span className="cli-kind">{status}</span>
          <code title={commandText(c)}>{c.path ? commandText(c) : spec.install ?? commandText(spec)}</code>
          {spec.id === 'pi' && <small>Oh My Pi와 별개입니다. Pi 계정 설정을 공유하는 pi-acp가 필요합니다.</small>}
          {spec.id === 'agoragentic-acp' && <small>외부 유료 서비스를 제공하는 에이전트입니다.</small>}
        </div>
        {(!c.path && !c.hidden ? <a href={spec.docs} target="_blank" rel="noreferrer">설치 안내</a> :
          <button type="button" className="button button-small" disabled={pending || !!used} onClick={()=>onPick(c)}>
            {c.hidden ? '다시 추가' : c.connectPath ? '경로 연결' : used ? '켜짐' : c.registered ? '사용하기' : '추가'}
          </button>)}
      </li>)}
    </ul>
    {!entries.length && <p className="cli-empty">일치하는 하네스가 없습니다. 다른 조건으로 검색하거나 직접 입력하세요.</p>}
  </>
}

export function CliDiscovery({ rows, candidates, providers, pending, query, onQuery, onPick, manual }: {
  rows: AgentSettings[]; candidates: CliCandidate[]; providers: ProviderCandidate[]; pending: boolean; query: string; onQuery: (s: string)=>void
  onPick: (row: CliCandidate) => void; manual: () => void
}) {
  const [catalog,setCatalog] = useState(!query)
  const find = query.trim().normalize('NFC').toLowerCase()
  const list = candidates.filter(c=> !find || [c.name,c.command,c.path].some(x=>x?.normalize('NFC').toLowerCase().includes(find)))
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
          {c.hidden ? '다시 추가' : c.connectPath ? '경로 연결' : disabled ? '켜짐' : existing ? '사용하기' : c.manual ? '인자 설정' : '추가'}
        </button>
      </li>
    )
  }
  const available = list.filter(c => c.hidden || c.connectPath || !c.registered || !rows.find(r=>r.id===c.registered)?.enabled)
  const registered = list.filter(c => !available.includes(c))
  return <div className="cli-discovery">
    <div className="cli-discovery-head">
      <button type="button" className="quiet" aria-pressed={catalog} onClick={()=>setCatalog(true)}>지원 목록 · {providers.length}</button>
      <button type="button" className="quiet" aria-pressed={!catalog} onClick={()=>setCatalog(false)}>이 Mac에서 찾기</button>
      <button type="button" className="quiet" disabled={pending} onClick={manual}>직접 입력</button>
    </div>
    <div className="cli-discovery-search">
      <Glyph name="search" size={15} />
      <input type="text" autoFocus aria-label={catalog ? '지원 목록 검색' : '설치된 CLI 찾기'} placeholder="이름 또는 명령어로 검색" autoComplete="off" maxLength={80} spellCheck={false}
        value={query} onChange={e => onQuery(e.target.value)} />
      {query && <button type="button" className="icon-button" aria-label="검색어 지우기" onClick={e=>{
        e.currentTarget.parentElement?.querySelector('input')?.focus()
        onQuery('')
      }}><Glyph name="close" size={13}/></button>}
    </div>
    {catalog ? <Catalog providers={providers} rows={rows} query={query} pending={pending} onPick={onPick} /> : <>
    <p>실행 경로에서 ACP 호환 후보를 찾습니다. 검색하는 동안 프로그램은 실행하지 않습니다.</p>
    <ul className="cli-options">
      {available.map(render)}
      {(!available.length || find) && registered.map(render)}
    </ul>
    {!list.length && <p className="cli-empty">일치하는 CLI가 없습니다. 실행 파일 경로와 ACP 인자를 직접 입력할 수 있습니다.</p>}
    {!!available.length && !find && !!registered.length && <details>
      <summary>이미 켜진 하네스 {registered.length}개</summary>
      <ul className="cli-options">{registered.map(render)}</ul>
    </details>}
    </>}
  </div>
}
