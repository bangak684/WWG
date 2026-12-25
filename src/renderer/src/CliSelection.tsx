import type { AgentSettings } from '../../shared/agents'
import type { CliInstallation, CliRequest } from '../../shared/cli'
import { Glyph } from './Mark'

const scopes = {
  all: '전체', installed: '설치됨', enabled: '켜짐', disabled: '꺼짐', busy: '작업 중', missing: '설치 필요',
}
export type CliFilter = { query: string; scope: keyof typeof scopes }
export const allClis: CliFilter = { query: '', scope: 'all' }

export function cliList(rows: AgentSettings[], installed: CliInstallation[], filter: CliFilter, selected: string[]) {
  const byId = new Map(installed.map(info => [info.id, info]))
  const query = filter.query.trim().normalize('NFC').toLowerCase()
  const visible = rows.map(cli => ({ cli, info: byId.get(cli.id) })).filter(({ cli, info }) => {
    const matches = {
      all: true, installed: cli.installed, enabled: cli.enabled, disabled: cli.installed && !cli.enabled,
      busy: info?.busy, missing: !cli.installed,
    }
    return matches[filter.scope] && (!query || [cli.name, cli.id, cli.command, info?.package, info?.path]
      .some(s => s?.normalize('NFC').toLowerCase().includes(query)))
  }).sort((a, b) => Number(b.cli.installed) - Number(a.cli.installed))
  const selectable = visible.filter(row => row.cli.installed)
  // 새로고침 또는 필터 변경으로 보이지 않게 된 항목은 묶음 작업에서 제외한다.
  const picked = new Set(selected)
  const chosen = selectable.filter(({ cli }) => picked.has(cli.id))
  return {
    visible, selectable, chosen,
    filtered: !!query || filter.scope !== 'all',
    canCheck: chosen.some(({ info }) => !info?.busy),
    canUpdate: chosen.some(({ info }) => info?.update && !info.busy),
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
}

export function CliSelection({ list, filter, pending, onFilter, onSelect, onEnable, manage }: Props) {
  const { selectable, chosen, canCheck, canUpdate } = list
  const ids = chosen.map(({ cli }) => cli.id)
  const all = !!ids.length && ids.length === selectable.length
  const change = (enabled: boolean) => chosen.filter(({ cli }) => cli.enabled !== enabled).map(({ cli }) => cli.id)
  const enable = change(true)
  const disable = change(false)
  return <>
    <div className="cli-filter">
      <label className="cli-discovery-search">
        <Glyph name="search" size={15} />
        <input type="text" aria-label="등록한 하네스 검색" placeholder="이름, 명령어 또는 경로 검색" maxLength={100}
          autoComplete="off" spellCheck={false} disabled={pending} value={filter.query}
          onChange={e => onFilter({ ...filter, query: e.target.value })} />
        {filter.query && <button type="button" className="icon-button" disabled={pending} aria-label="검색어 지우기"
          onClick={() => onFilter({ ...filter, query: '' })}><Glyph name="close" size={13}/></button>}
      </label>
      <select aria-label="하네스 상태" className="settings-select" value={filter.scope} disabled={pending}
        onChange={e => onFilter({ ...filter, scope: e.target.value as CliFilter['scope'] })}>
        {Object.entries(scopes).map(([value, text]) => <option value={value} key={value}>{text}</option>)}
      </select>
    </div>
    <div className="cli-batch" data-selected={!!ids.length} role="group" aria-label="선택한 하네스 관리">
      <label className="cli-pick-all">
        <input type="checkbox" aria-label="표시된 설치 항목 전체 선택" disabled={pending || !selectable.length}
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
        <small>켜기와 끄기는 새 대화에 적용됩니다. 연결 확인 시 CLI가 실행되며 빈 세션이 생길 수 있습니다.
          {chosen.some(({ info }) => info?.busy) && ' 작업 중인 항목은 연결 확인과 업데이트에서 건너뜁니다.'}
        </small>
      </> : <small>{selectable.length ? '표시된 설치 항목 ' + selectable.length + '개' : '선택할 수 있는 설치 항목이 없습니다.'}</small>}
    </div>
  </>
}
