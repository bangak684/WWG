import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentInput, AgentSettings } from '../../shared/agents'
import type { CliRequest, CliActivity, CliCandidate, CliInventory } from '../../shared/cli'
import type { AgentChoice } from '../../shared/types'
import { CliForm } from './CliForm'
import { CliDiscovery } from './CliDiscovery'
import { CliActivityBar } from './CliActivityBar'
import { CliRow } from './CliRow'
import { allClis, cliList, CliSelection, type CliFilter } from './CliSelection'
import { Glyph } from './Mark'
import { errorText } from './chatLogic'
import './cli-manager.css'

type Page = 'list' | 'discover' | { input?: AgentInput; previous: 'list' | 'discover' }
type Props = {
  onAgents: (choices: AgentChoice[]) => void
  onRemoved: () => void
  run: (work: Promise<unknown>) => void
  visible: boolean
  onModels: (id: string) => void
  onAccounts: (id: string) => void
}
const idle: CliActivity = {total: 0, results: []}

export function CliManager({ onAgents, onRemoved, run, visible, onModels, onAccounts }: Props) {
  const [rows, setRows] = useState<AgentSettings[]>([])
  const [inventory, setInventory] = useState<CliInventory>()
  const [activity, setActivity] = useState<CliActivity>(idle)
  const [pending, setPending] = useState(false)
  const [reading, setReading] = useState(true)
  const [issue, setIssue] = useState('')
  const [page, setPage] = useState<Page>('list')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<CliFilter>(allClis)
  const [selected, setSelected] = useState<string[]>([])
  const [feedback, setFeedback] = useState('')
  const count = useRef(0)
  const area = useRef<HTMLElement>(null)
  const refresh = useCallback(async () => {
    const seq = ++count.current
    setReading(true)
    try {
      const [fresh, snapshot] = await Promise.all([window.wwg.agentSettings(), window.wwg.cliInventory()])
      const enabled = await window.wwg.agents()
      if (count.current !== seq) return
      setRows(fresh)
      setInventory(snapshot)
      // 이전 작업의 알림을 닫았거나 창을 다시 열었으면 완료 보고서를 다시 띄우지 않는다.
      setActivity(prev => snapshot.activity.action || prev.action ? snapshot.activity : prev)
      setIssue('')
      onAgents(enabled)
    } catch (error) {
      if (count.current === seq) setIssue(errorText(error))
    } finally {
      if (count.current === seq) setReading(false)
    }
  }, [onAgents])
  useEffect(() => { void refresh() }, [refresh])

  const active = pending || !!activity.action
  const blocked = active || reading
  // 작업 중에는 진행률을, 평소에는 사용 중인 하네스 ID만 반영한다. 설치 경로는 다시 스캔하지 않는다.
  useEffect(() => {
    if (!visible || reading || !inventory || issue) return
    let stop = false
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const status = await window.wwg.cliActivity()
        if (stop) return
        if (status.action) setActivity(status)
        else if (active && !pending) { await refresh(); return }
        else if (!pending && status.busyIds) {
          const busy = new Set(status.busyIds)
          setInventory(prev => {
            if (!prev?.installed.some(info => busy.has(info.id) !== info.busy)) return prev
            return { ...prev, installed: prev.installed.map(info => ({ ...info, busy: busy.has(info.id) })) }
          })
        }
      } catch {
        if (!stop && active && !pending) { await refresh(); return }
      }
      if (!stop) timer = setTimeout(poll, active ? 450 : 3000)
    }
    timer = setTimeout(poll, active ? 350 : 1000)
    return () => { stop = true; clearTimeout(timer) }
  }, [visible, reading, !!inventory, active, pending, refresh, issue])

  // 검색 후보의 응답이 더 늦게 도착해도 설치 상태나 관리 결과를 덮어쓰지 않는다.
  useEffect(() => {
    if (!visible || page !== 'discover' || blocked) return
    let stop = false
    const timer = setTimeout(() => run(window.wwg.cliInventory(query).then(next => {
      if (!stop) setInventory(prev => prev && { ...prev, candidates: next.candidates, providers: next.providers })
    })), 180)
    return () => { stop = true; clearTimeout(timer) }
  }, [query, page, blocked, run, visible])

  const show = (next: Page, search = '') => {
    setPage(next)
    setQuery(search)
    setSelected([])
    setFeedback('')
    area.current?.closest('.settings-body')?.scrollTo({ top: 0 })
  }
  const track = async (work: () => Promise<void>) => {
    if (blocked) return
    setPending(true)
    setFeedback('')
    try { await work() } finally { setPending(false) }
  }
  const manage = (...request: CliRequest) => run(track(async () => {
    setActivity(idle)
    try {
      const done = await window.wwg.manageCli(...request)
      setActivity(done)
      if (done.results.some(r => r.state === 'removed')) onRemoved()
      if (done.results.some(r => r.state === 'restored')) { setFilter(allClis); show('list') }
    } finally {
      await refresh()
    }
  }))
  const enable = (target: AgentSettings | string[], value: boolean) => run(track(async () => {
    await window.wwg.setAgentEnabled(Array.isArray(target) ? target : target.id, value)
    setSelected([])
    await refresh()
    setActivity(idle)
    if (Array.isArray(target)) {
      setFeedback('새 대화에서 하네스 ' + target.length + '개를 ' + (value ? '켰습니다.' : '껐습니다.'))
    } else if (page === 'discover') {
      setFilter(allClis)
      show('list')
      setFeedback(target.name + ' · 새 대화에서 선택할 수 있습니다.')
    }
  }))
  const save = (input: AgentInput) => track(async () => {
    const { id, name, command, args } = input
    if (!await window.wwg.saveAgent({ id, name, command, args })) return
    setFilter(allClis)
    show('list')
    await refresh()
    setActivity(idle)
    setFeedback(name + (id ? ' 설정을 저장했습니다.' : ' 추가 완료 · 연결 확인으로 모델 목록을 확인하세요.'))
  })
  const pick = (c: CliCandidate) => {
    if (c.hidden && c.presetId) return manage('restore', c.presetId)
    if (c.connectPath && c.registered) return manage('connect', c.registered)
    const row = rows.find(r => r.id === c.registered)
    if (row) return enable(row, true)
    if (c.manual) return show({ input: c, previous: 'discover' }, query)
    run(save(c))
  }

  const installed = inventory?.installed ?? []
  const managed = installed.filter(i => i.update && !i.busy).length
  const list = cliList(rows, installed, filter, selected)
  const changeFilter = (next: CliFilter) => {
    setFilter(next)
    if (next.query !== filter.query || next.scope !== filter.scope) setSelected([])
  }
  const reload = () => { setSelected([]); setFeedback(''); setActivity(idle); void refresh() }
  const tools = <div className="cli-tools">
    <button type="button" className="button cli-refresh" aria-label="CLI 새로고침" title="설치 상태 다시 확인" disabled={blocked}
      onClick={reload}><Glyph name="refreshCli" size={15}/></button>
    {!list.filtered && !list.chosen.length && <button type="button" className="button cli-all" disabled={blocked || !managed}
      title={'작업 중인 항목과 직접 관리하는 항목은 건너뜁니다. 현재 ' + managed + '개의 업데이트를 확인할 수 있습니다.'}
      onClick={() => manage('updateAll')}><Glyph name="downloadCli" size={14}/>모두 업데이트</button>}
    <button type="button" className="button button-primary" disabled={blocked} onClick={() => show('discover')}>
      <Glyph name="plus" size={14}/>하네스 추가
    </button>
  </div>

  return <section className="other-clis cli-manager" aria-label="CLI 관리" ref={area}>
    {issue && <div className="cli-activity" role="alert" data-issues="true">
      <span>설치 정보를 새로 읽지 못했습니다. {issue}</span>
      <button type="button" className="button button-small" disabled={reading} onClick={reload}>다시 시도</button>
    </div>}
    {!inventory && reading && <div className="cli-empty" role="status">이 Mac의 하네스를 확인하고 있습니다…</div>}
    {page === 'list' && inventory && (rows.length
      ? <CliSelection list={list} filter={filter} pending={blocked || !!issue} tools={tools}
          onSelect={setSelected} onFilter={changeFilter} onEnable={enable} manage={manage}/>
      : <div className="cli-empty"><Glyph name="terminal" size={24}/><strong>등록한 하네스가 없습니다.</strong>
          <p>이 Mac에 설치한 CLI를 찾아 추가하거나 직접 입력하세요.</p>{tools}</div>)}
    <CliActivityBar status={activity} dismiss={() => setActivity(idle)}/>
    {feedback && <div className="cli-activity" role="status"><Glyph name="checkCircle" size={15}/>{feedback}</div>}
    {page === 'list' && !!rows.length && <>
      <ul className="cli-entries" aria-label="등록한 하네스" aria-busy={reading}>
        {list.visible.map(({ cli, info, adapterOnly }) =>
          <CliRow key={cli.id} cli={cli} info={info} adapterOnly={adapterOnly}
            pending={blocked || !!issue} activity={activity} manage={manage}
            selected={cli.installed && selected.includes(cli.id)}
            onSelect={value => setSelected(prev => value ? [...prev, cli.id] : prev.filter(id => id !== cli.id))}
            onModels={cli.enabled && cli.installed ? () => onModels(cli.id) : undefined} onAccounts={() => onAccounts(cli.id)}
            onFind={() => show('discover', (cli.command.split('/').at(-1) ?? '').slice(0, 80))}
            onEdit={() => show({ input: cli, previous: 'list' })} onToggle={v => enable(cli, v)}/>
        )}
      </ul>
      {!list.visible.length && <div className="cli-empty" role="status">
        <Glyph name="search" size={22}/><strong>조건에 맞는 하네스가 없습니다.</strong>
        <button type="button" className="button button-small" onClick={() => changeFilter(allClis)}>전체 보기</button>
      </div>}
      <p className="cli-help">이름을 누르면 설치 위치와 관리 명령을 볼 수 있습니다. 연결 확인 시 CLI에 빈 세션이 남을 수 있습니다.</p>
    </>}
    {page !== 'list' && <div className="cli-management">
      <button type="button" className="quiet" disabled={blocked} onClick={() => show('list')}>
        <Glyph name="arrowLeft" size={14}/>목록으로
      </button>
      <h2>{page === 'discover' ? '하네스 추가' : page.input?.id ? '실행 설정 편집' : '직접 입력'}</h2>
    </div>}
    {page === 'discover' && <CliDiscovery rows={rows} providers={inventory?.providers ?? []} query={query} onQuery={setQuery}
      candidates={inventory?.candidates ?? []} pending={blocked || !!issue} onPick={pick} manual={() => show({ previous: 'discover' }, query)}/>}
    {typeof page === 'object' && <div className="cli-discovery cli-edit">
      <CliForm key={page.input?.command ?? 'new'} initial={page.input} onSave={save} onCancel={() => show(page.previous, query)}/>
    </div>}
  </section>
}
