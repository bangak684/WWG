import type { ReactNode } from 'react'
import type { AgentSettings } from '../../shared/agents'
import type { CliInstallation, CliRequest } from '../../shared/cli'
import { Glyph } from './Mark'
import { cliStatus } from './cliStatus'

const scopes = {
  all: '전체', installed: '설치됨', enabled: '켜짐', busy: '작업 중', attention: '확인 필요',
  disabled: '꺼짐', missing: '설치 필요', login: '로그인 필요', failed: '연결 실패',
  connected: '연결됨', unchecked: '연결 확인 전', authenticated: '인증 확인됨', unverified: '인증 미확인',
  managed: '업데이트 지원', manual: '직접 관리', runner: '실행기만 확인', noVersion: '버전 미확인',
}
const summary = [
  ['all', 'layers'], ['installed', 'terminal'], ['enabled', 'checkCircle'], ['busy', 'activity'], ['attention', 'alert'],
] as const
type Scope = keyof typeof scopes
type Sort = 'default' | 'name' | 'recent' | 'attention'
export type CliFilter = { query: string; scope: Scope; sort?: Sort }
export const allClis: CliFilter = { query: '', scope: 'all' }

export function cliList(rows: AgentSettings[], installed: CliInstallation[], filter: CliFilter, selected: string[], now = Date.now()) {
  const byId = new Map(installed.map(info => [info.id, info]))
  const query = filter.query.trim().normalize('NFC').toLowerCase()
  const counts = Object.fromEntries(Object.keys(scopes).map(s => [s, 0])) as Record<Scope, number>
  const visible = rows.map(cli => {
    const info = byId.get(cli.id)
    const status = cliStatus(cli, info, now)
    const { check, auth, installed, runnable, runner, adapterOnly, managed } = status
    const login = auth === 'login'
    const failed = check?.state === 'failed'
    const missing = status.installation === 'missing'
    const matches = {
      all: true, installed, enabled: cli.enabled, disabled: runnable && !cli.enabled,
      busy: !!info?.busy, missing, login, failed, runner,
      attention: login || failed || ((!runnable || adapterOnly) && cli.enabled),
      connected: check?.state === 'connected', unchecked: runnable && !check,
      authenticated: auth === 'authenticated', unverified: !!check && auth === 'unknown',
      managed, manual: installed && !info?.update, noVersion: installed && !status.version,
    }
    for (const key of Object.keys(matches) as Scope[]) if (matches[key]) counts[key]++
    return { cli, info, status, matches }
  }).filter(({ cli, info, status, matches }) => matches[filter.scope] && (!query ||
    [cli.name, cli.id, cli.command, info?.package, info?.path, info?.source, status.version, info?.runner]
      .some(s => s?.normalize('NFC').toLowerCase().includes(query))))
    .sort((a, b) => {
      if (filter.sort === 'name') return a.cli.name.localeCompare(b.cli.name, 'ko', { numeric: true })
      if (filter.sort === 'recent') return (b.status.check?.checkedAt ?? 0) - (a.status.check?.checkedAt ?? 0)
      if (filter.sort === 'attention' && a.matches.attention !== b.matches.attention) return a.matches.attention ? -1 : 1
      return Number(b.status.runnable) - Number(a.status.runnable)
    })
  const selectable = visible.filter(row => row.status.runnable)
  // 새로고침 또는 필터 변경으로 보이지 않게 된 항목은 묶음 작업에서 제외한다.
  const picked = new Set(selected)
  const chosen = selectable.filter(({ cli }) => picked.has(cli.id))
  return {
    visible, selectable, chosen, counts,
    filtered: !!query || filter.scope !== 'all',
    canCheck: chosen.some(({ info }) => !info?.busy),
    canUpdate: chosen.some(({ info, status }) => status.managed && !info?.busy),
  }
}

type Props = {
  list: ReturnType<typeof cliList>
  filter: CliFilter
  pending: boolean
  onFilter: (value: CliFilter) => void
  onSelect: (ids: string[]) => void
  onEnable: (ids: string[], value: boolean) => void
  manage: (...request: CliRequest) => void
  tools?: ReactNode
}

export function CliSelection({ list, filter, pending, onFilter, onSelect, onEnable, manage, tools }: Props) {
  const { selectable, chosen, counts, canCheck, canUpdate } = list
  const ids = chosen.map(({ cli }) => cli.id)
  const all = !!ids.length && ids.length === selectable.length
  const change = (enabled: boolean) => chosen.filter(({ cli }) => cli.enabled !== enabled).map(({ cli }) => cli.id)
  const enable = change(true)
  const disable = change(false)
  return <>
    <div className="cli-summary" role="group" aria-label="하네스 현황">
      {summary.map(([scope, icon]) => (
        <button key={scope} type="button" data-scope={scope} data-empty={!counts[scope]}
          aria-pressed={filter.scope === scope} disabled={pending}
          title={scope === 'attention' ? '로그인이 필요하거나 연결에 실패한 항목, 켜져 있지만 설치를 확인할 수 없는 항목' :
            scope === 'installed' ? '이 Mac에서 실행 파일을 찾은 하네스입니다. npx·uvx만 있는 항목은 제외합니다.' :
            scope === 'enabled' ? '새 대화에 표시하도록 설정한 항목' : scope === 'busy' ? 'WWG에서 작업 중인 하네스' : scopes[scope] + ' 보기'}
          onClick={() => onFilter({ ...filter, scope: filter.scope === scope ? 'all' : scope })}>
          <span><Glyph name={icon} size={15}/>{scopes[scope]}</span>
          <strong>{counts[scope]}</strong>
        </button>
      ))}
    </div>
    <div className="cli-filter">
      <div className="cli-discovery-search">
        <Glyph name="search" size={15} />
        <input type="text" aria-label="등록한 하네스 검색" placeholder="이름, 명령어, 경로 검색" maxLength={100}
          autoComplete="off" spellCheck={false} disabled={pending} value={filter.query}
          onChange={e => onFilter({ ...filter, query: e.target.value })} />
        {filter.query && <button type="button" className="icon-button" disabled={pending} aria-label="검색어 지우기"
          onClick={e => {
            e.currentTarget.parentElement?.querySelector('input')?.focus()
            onFilter({ ...filter, query: '' })
          }}><Glyph name="close" size={13}/></button>}
      </div>
      <select aria-label="하네스 상태" className="settings-select" value={filter.scope} disabled={pending}
        onChange={e => onFilter({ ...filter, scope: e.target.value as Scope })}>
        {Object.entries(scopes).map(([value, text]) => <option value={value} key={value}>{value === 'all' ? '전체 상태' : text} · {counts[value as Scope]}</option>)}
      </select>
      <select aria-label="하네스 정렬" className="settings-select" value={filter.sort ?? 'default'} disabled={pending}
        onChange={e => onFilter({ ...filter, sort: e.target.value as Sort })}>
        <option value="default">기본순</option><option value="name">이름순</option>
        <option value="recent">최근 확인순</option><option value="attention">확인 필요순</option>
      </select>
      {tools}
    </div>
    <div className="cli-batch" data-selected={!!ids.length} role="group" aria-label="선택한 하네스 관리">
      <label className="cli-pick-all">
        <input type="checkbox" aria-label="표시된 실행 가능 항목 전체 선택" disabled={pending || !selectable.length}
          checked={all} ref={node => { if (node) node.indeterminate = !!ids.length && !all }}
          onChange={() => onSelect(all ? [] : selectable.map(({ cli }) => cli.id))} />
        {ids.length ? ids.length + '개 선택' : '전체 선택'}
      </label>
      {ids.length ? <>
        <button type="button" className="quiet" disabled={pending} onClick={() => onSelect([])}>선택 해제</button>
        <div className="cli-batch-actions">
          <button type="button" className="button button-small" disabled={pending || !enable.length} onClick={() => onEnable(enable, true)}>켜기</button>
          <button type="button" className="button button-small" disabled={pending || !disable.length} onClick={() => onEnable(disable, false)}>끄기</button>
          <button type="button" className="button button-small" disabled={pending || !canCheck}
            onClick={() => manage('checkSelected', ids)}><Glyph name="activity" size={13}/>연결 확인</button>
          <button type="button" className="button button-small" disabled={pending || !canUpdate}
            onClick={() => manage('updateSelected', ids)}><Glyph name="downloadCli" size={13}/>선택 업데이트</button>
        </div>
        <small>켜기·끄기는 새 대화에 적용됩니다. 연결 확인 시 CLI에 빈 세션이 남을 수 있습니다.
          {chosen.some(({ info }) => info?.busy) && ' 작업 중인 항목은 연결 확인과 업데이트에서 건너뜁니다.'}
        </small>
      </> : <>
        <span aria-live="polite">{list.visible.length}개 표시</span>
        {list.filtered && <button type="button" className="quiet" disabled={pending}
          onClick={() => onFilter({ ...allClis, sort: filter.sort })}>필터 초기화</button>}
        <small>스위치를 켜면 새 대화에 표시됩니다.</small>
      </>}
    </div>
  </>
}
