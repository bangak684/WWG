import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AgentInput, AgentSettings } from '../../shared/agents'
import { CLI_CHECK_LIFETIME, type CliRequest, type CliActivity, type CliCandidate, type CliInventory } from '../../shared/cli'
import type { AgentChoice } from '../../shared/types'
import { CliForm } from './CliForm'
import { CliDiscovery } from './CliDiscovery'
import { CliActivityBar } from './CliActivityBar'
import { CliRow } from './CliRow'
import { freshCheck, reconcileActivity, refreshCliRows } from './cliStatus'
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
  const mutating = useRef(false)
  const area = useRef<HTMLElement>(null)
  const returnFocus = useRef<HTMLElement | string | null>(null)
  const rememberFocus = useCallback(() => {
    if (typeof returnFocus.current === 'string') return
    const target = document.activeElement
    if (target instanceof HTMLElement && area.current?.contains(target)) returnFocus.current = target
  }, [])
  const refresh = useCallback(async () => {
    const seq = ++count.current
    rememberFocus()
    setReading(true)
    try {
      const [fresh, snapshot] = await Promise.all([window.wwg.agentSettings(), window.wwg.cliInventory()])
      const enabled = await window.wwg.agents()
      if (count.current !== seq) return
      setRows(fresh)
      setInventory(snapshot)
      setActivity(prev => reconcileActivity(prev, snapshot.activity))
      setIssue('')
      onAgents(enabled)
    } catch (error) {
      if (count.current !== seq) return
      // 새 계정·실행 경로와 맞는지 확인하지 못한 이전 결과를 현재 상태로 남기지 않는다.
      setRows([])
      setInventory(undefined)
      setSelected([])
      setActivity(idle)
      setIssue(errorText(error) || '잠시 후 다시 시도하세요.')
    } finally {
      if (count.current === seq) setReading(false)
    }
  }, [onAgents, rememberFocus])
  // 다른 프로필에서 돌아온 첫 화면에도 이전 계정의 연결·인증 결과가 보이지 않게 한다.
  useLayoutEffect(() => {
    if (!visible) return
    setInventory(prev => prev?.installed.some(item => item.connection) ? {
      ...prev, installed: prev.installed.map(item => item.connection ? { ...item, connection: undefined } : item),
    } : prev)
    setActivity(prev => prev.action ? prev : idle)
    void refresh()
  }, [refresh, visible])

  // 가장 먼저 만료될 행에만 타이머를 둔다. 잠자기와 시계 변경 뒤에는 복귀 시점에 다시 판정한다.
  useEffect(() => {
    const installed = inventory?.installed
    if (!installed?.some(i => i.connection)) return
    let timer: ReturnType<typeof setTimeout>
    const expire = () => {
      clearTimeout(timer)
      const now = Date.now()
      let next = Infinity
      const stale = new Map<string, string>()
      for (const { id, connection } of installed) {
        if (!connection) continue
        if (freshCheck(connection, now)) next = Math.min(next, connection.checkedAt + CLI_CHECK_LIFETIME)
        else stale.set(id, connection.message)
      }
      if (stale.size) {
        rememberFocus()
        setInventory(prev => prev?.installed === installed ? {
          ...prev, installed: installed.map(i => stale.has(i.id) ? { ...i, connection: undefined } : i),
        } : prev)
        setActivity(prev => prev.action ? prev : {
          ...prev, results: prev.results.filter(r => stale.get(r.id) !== r.message),
        })
      } else if (Number.isFinite(next)) timer = setTimeout(expire, next - now)
    }
    expire()
    window.addEventListener('focus', expire)
    document.addEventListener('visibilitychange', expire)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', expire)
      document.removeEventListener('visibilitychange', expire)
    }
  }, [inventory?.installed, visible, rememberFocus])

  const active = pending || !!activity.action
  const blocked = active || reading
  useLayoutEffect(() => {
    const target = returnFocus.current
    if (!target || (visible && blocked)) return
    returnFocus.current = null
    // 비활성화된 단추나 만료로 사라진 행에서만 복귀한다. 사용자가 옮긴 초점은 유지한다.
    if (!visible || document.activeElement !== document.body) return
    if (typeof target !== 'string' && target.isConnected && !target.matches(':disabled')) {
      target.focus({ preventScroll:true })
      return
    }
    const next = issue ? '.cli-retry' : typeof target === 'string' ? target
      : target.matches('.cli-retry') ? '.cli-refresh' : '.cli-filter select'
    const control = area.current?.querySelector<HTMLElement>(next) ?? area.current?.querySelector<HTMLElement>('.cli-filter select')
    control?.focus()
  }, [blocked, filter, inventory, issue, page, selected, visible])
  // 주기적으로 읽는 활동에는 파일 탐색이나 CLI 실행이 없다.
  useEffect(() => {
    if (!visible || reading || !inventory || issue) return
    const { installed, activity: report } = inventory
    let stop = false
    let revision = 0
    let timer: ReturnType<typeof setTimeout>
    const reconcile = (status: CliActivity, verified?: CliInventory['installed']) => {
      setActivity(prev => reconcileActivity(prev, status))
      const rows = refreshCliRows(installed, report, status, verified)
      if (rows !== installed) {
        rememberFocus()
        setInventory(prev => prev?.installed === installed ? { ...prev, installed: rows } : prev)
      }
    }
    // 터미널에서 로그인하거나 프로필을 변경한 뒤 돌아오면 검색용 읽기로 파일만 대조한다.
    // 버전 명령·인증 명령·모델 조회는 다시 실행하지 않는다.
    const onFocus = () => {
      if (active || !installed.some(row => row.connection && freshCheck(row.connection, Date.now()))) return
      const request = ++revision
      void window.wwg.cliInventory('').then(snapshot => {
        if (!stop && revision === request && !snapshot.activity.action) reconcile(snapshot.activity, snapshot.installed)
      }, () => { /* 조회가 끊겨도 기존 만료 타이머와 활동 확인은 계속한다. */ })
    }
    async function poll() {
      try {
        const status = await window.wwg.cliActivity()
        if (stop) return
        if (status.action) setActivity(status)
        else if (active && !pending) { await refresh(); return }
        else if (!pending) reconcile(status)
      } catch {
        if (!stop && active && !pending) { await refresh(); return }
      }
      if (!stop) timer = setTimeout(poll, active ? 450 : 3000)
    }
    timer = setTimeout(poll, active ? 350 : 1000)
    window.addEventListener('focus', onFocus)
    return () => { stop = true; clearTimeout(timer); window.removeEventListener('focus', onFocus) }
  }, [visible, reading, inventory?.installed, inventory?.activity, active, pending, refresh, issue, rememberFocus])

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
    if (next === 'list') {
      const id = typeof page === 'object' && page.input?.id
      returnFocus.current = id ? `.cli-entry[data-id="${CSS.escape(id)}"] .cli-expand` : '.cli-tools .button-primary'
    }
    setPage(next)
    setQuery(search)
    setSelected([])
    setFeedback('')
    area.current?.closest('.settings-body')?.scrollTo({ top: 0 })
  }
  const track = async (work: () => Promise<void>) => {
    if (blocked || mutating.current) return
    rememberFocus()
    mutating.current = true
    setPending(true)
    setFeedback('')
    try { await work() } finally { mutating.current = false; setPending(false) }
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
  const list = cliList(rows, installed, filter, selected)
  const selecting = visible && page === 'list' && !!list.chosen.length
  // 선택 도구가 여러 줄로 바뀌어도 키보드로 이동한 행이 그 아래에 보이게 한다.
  useLayoutEffect(() => {
    const manager = area.current
    const bar = manager?.querySelector<HTMLElement>('.cli-batch')
    if (!selecting || !manager || !bar) return
    const measure = () => manager.style.setProperty('--cli-batch-height', bar.offsetHeight + 'px')
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(bar)
    return () => {
      observer.disconnect()
      manager.style.removeProperty('--cli-batch-height')
    }
  }, [selecting])
  const managed = list.visible.filter(({ status, info }) => status.managed && !info?.busy).length
  const changeFilter = (next: CliFilter) => {
    rememberFocus()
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
      <button type="button" className="button button-small cli-retry" disabled={reading} onClick={reload}>다시 시도</button>
    </div>}
    {reading && (!inventory || (page === 'list' && !list.visible.length)) &&
      <div className="cli-empty" role="status">이 Mac의 하네스를 확인하고 있습니다…</div>}
    {page === 'list' && inventory && (rows.length
      ? <CliSelection list={list} filter={filter} pending={blocked || !!issue} tools={tools}
          onSelect={ids => {
            if (!ids.length) returnFocus.current = '.cli-pick-all input'
            setSelected(ids)
          }} onFilter={changeFilter} onEnable={enable} manage={manage}/>
      : <div className="cli-empty"><Glyph name="terminal" size={24}/><strong>등록한 하네스가 없습니다.</strong>
          <p>이 Mac에 설치한 CLI를 찾아 추가하거나 직접 입력하세요.</p>{tools}</div>)}
    <CliActivityBar status={activity} dismiss={() => setActivity(idle)}/>
    {feedback && !issue && <div className="cli-activity" role="status"><Glyph name="checkCircle" size={15}/>{feedback}</div>}
    {page === 'list' && !!rows.length && <>
      <ul className="cli-entries" aria-label="등록한 하네스" aria-busy={reading}>
        {list.visible.map(({ cli, info, status }) =>
          <CliRow key={cli.id} cli={cli} info={info} status={status}
            pending={blocked || !!issue} activity={activity} manage={manage}
            selected={status.runnable && selected.includes(cli.id)}
            onSelect={value => setSelected(prev => value ? [...prev, cli.id] : prev.filter(id => id !== cli.id))}
            onModels={cli.enabled && status.runnable ? () => onModels(cli.id) : undefined} onAccounts={() => onAccounts(cli.id)}
            onFind={() => show('discover', (cli.command.split('/').at(-1) ?? '').slice(0, 80))}
            onEdit={() => show({ input: cli, previous: 'list' })} onToggle={v => enable(cli, v)}/>
        )}
      </ul>
      {!reading && !list.visible.length && <div className="cli-empty" role="status">
        <Glyph name="search" size={22}/><strong>조건에 맞는 하네스가 없습니다.</strong>
        <button type="button" className="button button-small" onClick={() => changeFilter(allClis)}>전체 보기</button>
      </div>}
      <p className="cli-help">이름을 누르면 설치 위치와 버전 근거를 볼 수 있습니다. 연결과 인증 결과는 {CLI_CHECK_LIFETIME / 60_000}분간 표시됩니다. 연결 확인 시 CLI에 빈 세션이 남을 수 있습니다.</p>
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
