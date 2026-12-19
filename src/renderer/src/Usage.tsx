import { useEffect, useRef, useState } from 'react'
import { inTime, type CliLimits } from '../../shared/limits'
import type { AgentChoice, CoralInput, CoralState } from '../../shared/types'
import { estimate, formatCost, totalOf, type Usage, type UsageReport } from '../../shared/usage'
import { errorText } from './chatLogic'

export function CoralSettings() {
  const [state, set] = useState<CoralState>()
  const field = useRef<HTMLInputElement>(null)
  const [busy, working] = useState(false)
  const [error, fail] = useState('')
  useEffect(() => { window.wwg.coralState().then(set, e => fail(errorText(e))) }, [])
  async function connect(input: CoralInput) {
    working(true)
    fail('')
    if (field.current) field.current.value = ''
    try { set(await window.wwg.coralConnect(input)) }
    catch (e) { fail(errorText(e)) }
    finally { working(false) }
  }
  return <section className="coral-settings">
    <div className="limits-head"><h2>CoralBricks</h2><span>{state?.connected ? (state.omp ? 'OMP 연결 · 모델 ' : 'DeepSeek Harness 연결 · 모델 ') + state.models.length + '개' : '월 $9.99 구독'}</span></div>
    <p className="none">OpenCode와 DeepSeek Harness에서 키 하나를 공유합니다. 두 CLI의 요청은 한 번에 하나씩 처리합니다.</p>
    {state?.connected && <p className="none">{state.models.join(' · ')}<br/>새 대화에서 모델 선택을 열고 CoralBricks를 검색하세요.</p>}
    <div className="coral-actions">
      {state?.legacy && <button type="button" className="button button-small" disabled={busy} onClick={() => void connect({ source: 'legacy' })}>이전 키를 DeepSeek Harness로 옮기기</button>}
      <button type="button" className="button button-small" disabled={busy} onClick={() => void connect({ source: 'dsh' })}>DeepSeek Harness 키로 연결</button>
      <button type="button" className="button button-small" disabled={busy} onClick={() => void connect({ source: 'omp' })}>{state?.omp ? 'OMP에서 다시 읽기' : 'OMP 구독 키로 연결'}</button>
    </div>
    <form className="form coral-form" onSubmit={e => { e.preventDefault(); void connect(field.current?.value ?? '') }}>
      <input ref={field} type="password" required autoComplete="off" spellCheck={false} disabled={busy}
        aria-label="CoralBricks 구독 전용 키" placeholder={state?.saved ? '새 구독 키로 교체' : '구독 전용 키 입력'} />
      <button className="button button-small" disabled={busy}>{busy ? '확인 중…' : '확인 후 하네스에 저장'}</button>
      {state?.saved && <button type="button" className="button button-small" disabled={busy} onClick={() => void connect(null)}>{state.legacy ? '이전 키 삭제' : '연결 해제'}</button>}
    </form>
    <p className="none">구독 전용 키만 입력하세요. DeepSeek Harness의 .credentials.yaml에 평문으로 저장합니다. 연결을 해제해도 하네스와 OMP의 원본 키는 유지됩니다.</p>
    {(error || state?.error) && <p className="notice" role="alert">{error || state?.error}</p>}
  </section>
}

function Limits() {
  const [list, setList] = useState<CliLimits[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [at, setAt] = useState(0)
  const version = useRef(0)
  const load = async (force: boolean, toggle?: CliLimits) => {
    const serial = ++version.current
    setLoading(true)
    setError('')
    try {
      if (toggle) await window.wwg.quotaEnabled(toggle.id, !toggle.enabled)
      const next = await window.wwg.limits(force)
      if (serial === version.current) { setList(next); setAt(Date.now()) }
    } catch (e) { if (serial === version.current) setError(errorText(e)) }
    finally { if (serial === version.current) setLoading(false) }
  }
  useEffect(() => {
    void load(false)
    const timer = setInterval(() => { if (!document.hidden) void load(true) }, 60_000)
    return () => { clearInterval(timer); version.current++ }
  }, [])
  return <section className="limits" aria-label="계정 한도">
    <div className="limits-head">
      <h2>계정 한도</h2>
      <button className="quiet" disabled={loading} onClick={() => void load(true)}>{loading ? '읽는 중…' : '새로 읽기'}</button>
    </div>
    {error && <p className="notice" role="alert">{error}</p>}
    {list.map(cli => <div key={cli.id} className="limit-cli">
      <h3>{cli.name}{cli.plan && <span className="limit-plan">{cli.plan}</span>}
        {cli.enabled !== undefined && <button className="button button-small" disabled={loading} onClick={() => void load(true,cli)}>{cli.enabled ? '조회 끄기' : 'dsh 키로 조회 켜기'}</button>}
      </h3>
      {cli.note && <p className="none">{cli.note}</p>}
      {cli.balances?.map(b => <strong key={b.currency}>{b.amount} {b.currency} </strong>)}
      {cli.windows.map((w,i) => <div key={i} className={w.leftPercent <= 10 ? 'limit limit-low' : 'limit'}>
        <span className="limit-label" title={w.label}>{w.label}</span>
        <meter min={0} max={100} value={w.leftPercent} aria-label={cli.name + ' ' + w.label + ' 남은 한도'} />
        <span className="limit-left">{w.leftPercent}% 남음</span>
        <span className="limit-reset" title={w.resetsAt ? new Date(w.resetsAt).toLocaleString('ko-KR') : undefined}>{w.resetsAt ? inTime(w.resetsAt, at) + ' 초기화' : ''}</span>
      </div>)}
    </div>)}
    <p className="none">이 화면에서는 1분마다 한도를 확인합니다. Go와 DeepSeek는 조회를 켠 계정만 dsh에 저장된 키로 공식 서버에 연결합니다.</p>
  </section>
}

const fmt = (n: number) => n.toLocaleString('ko-KR')
const tokens = (u:Usage) => fmt(u.inputTokens + u.outputTokens)
type Row = { id: string; name: string; total: Usage | null; agent?: string; byProvider?: Record<string, Usage> }
const tabs = ['일별','세션별','사용 CLI별','폴더별'] as const
function readPrices(): Record<string, string[]> {
  try {
    const data = JSON.parse(localStorage.getItem('wwg-usage-prices') ?? '{}')
    if (data && typeof data === 'object') return data
  } catch { /* no custom rates */ }
  return {}
}

export function UsageReportView({ clis }: { clis: AgentChoice[] }) {
  const [report, setReport] = useState<UsageReport | null>(null)
  const [error, setError] = useState('')
  const [tab, select] = useState<typeof tabs[number]>('일별')
  const [prices, setPrices] = useState(readPrices)
  const [provider, choose] = useState('codex')
  const [period, setPeriod] = useState<'today'|'month'>('month')
  useEffect(() => {
    let current = true
    const load = () => window.wwg.usage().then(r => { if (current) { setReport(r); setError('') } }, e => { if (current) setError(errorText(e)) })
    void load()
    const timer = setInterval(() => { if (!document.hidden) void load() }, 5000)
    return () => { current = false; clearInterval(timer) }
  }, [])
  const labels: Record<string,string> = { 'deepseek/go':'dsh · OpenCode Go', 'deepseek/official':'dsh · DeepSeek 공식', 'deepseek/coral':'dsh · CoralBricks', 'opencode/coral':'OpenCode · CoralBricks' }
  const name = (id:string) => labels[id] ?? clis.find(c => c.id === id)?.name ?? id
  const totals = report && totalOf(report)
  const rows: Row[] = !report ? [] : tab === '세션별' ? (report.sessions ?? []).map(s => ({...s, name: s.title || s.id}))
    : tab === '일별' ? (report.days ?? []).map(d => ({ ...d, name: d.id }))
    : (tab === '폴더별' ? report.folders : report.providers).map(r => ({
      id: r.id, agent: tab === '사용 CLI별' ? r.id : undefined, name: tab === '폴더별' ? r.id.split('/').filter(Boolean).at(-1) ?? r.id : name(r.id), total: r[period],
    }))
  function amount(u: Usage, agent?: string) {
    const p = agent && prices[agent]
    if (p && p[0] && p[1]) return estimate(u,{ input:Number(p[0]),output:Number(p[1]) })
    return null
  }
  function cost(r: Row) {
    if (!r.total || !(r.total.inputTokens || r.total.outputTokens || r.total.costUsd)) return '—'
    if (r.byProvider) {
      const parts = Object.entries(r.byProvider).map(([id,u]) => ({ estimated:amount(u,id), usd:u.costUsd }))
      const known = parts.filter(p => p.estimated !== null || p.usd !== null)
      if (!known.length) return '미제공'
      return (known.length < parts.length ? '일부 ' : '') + (known.some(p => p.estimated !== null) ? '≈' : '') + formatCost(known.reduce((sum,p) => sum + (p.estimated ?? p.usd ?? 0), 0))
    }
    const manual = amount(r.total, r.agent)
    return manual === null ? formatCost(r.total.costUsd) : '≈' + formatCost(manual)
  }
  return <>
    {error && <p role="alert" className="notice">{error}</p>}
    {totals && <div className="usage-summary">{(['today','month'] as const).map(k => <div key={k}>
      <span>{k === 'today' ? '오늘' : '이번 달'} · 토큰</span><strong>{tokens(totals[k])}</strong>
      <span>입력 {fmt(totals[k].inputTokens)} · 출력 {fmt(totals[k].outputTokens)}</span>
    </div>)}</div>}
    <div className="usage-tabs">
      {tabs.map(t => <button key={t} className="quiet" aria-pressed={t===tab} onClick={() => select(t)}>{t}</button>)}
      {(tab === '사용 CLI별' || tab === '폴더별') && <select className="settings-select" aria-label="기간" value={period} onChange={e => setPeriod(e.target.value === 'today' ? 'today' : 'month')}><option value="today">오늘</option><option value="month">이번 달</option></select>}
    </div>
    {!!report?.incomplete && <p className="notice">dsh 기록 {report.incomplete}개를 끝까지 읽지 못했습니다. 다음 갱신 때 다시 확인합니다.</p>}
    <div className="usage-scroll">
      <table className="usage-table"><thead><tr><th>{tab === '세션별' ? '세션 누적' : tab === '일별' ? '날짜' : '이름'}</th><th>입력</th><th>출력</th><th>합계</th><th>금액</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.id}>
          <th scope="row" title={r.name + ' · ' + r.id}>{r.name}{tab === '세션별' && r.agent && <small>{name(r.agent)}</small>}</th>
          {r.total ? <><td>{fmt(r.total.inputTokens)}</td><td>{fmt(r.total.outputTokens)}</td><td>{tokens(r.total)}</td><td>{cost(r)}</td></> : <td colSpan={4}>사용 기록 없음</td>}
        </tr>)}</tbody>
      </table>
      {!rows.length && <p className="none">{report ? '이 기간에 기록된 사용량이 없습니다.' : '기록 확인 중…'}</p>}
    </div>
    <p className="none">입력에는 캐시가 포함됩니다. 금액은 CLI가 보고한 달러 기준이며 구독료와 다릅니다. ‘일부’는 금액이 있는 항목만 더한 값입니다.</p>
    <details className="usage-pricing">
      <summary>예상 비용 단가 설정</summary>
      <p className="none">100만 토큰당 평균 달러 단가를 입력하면 ≈ 표시로 추산합니다. 캐시 할인을 반영한 평균 단가를 사용하세요. 비우면 원래 금액으로 돌아갑니다.</p>
      <div className="form coral-form">
        <select className="settings-select" aria-label="단가 설정 대상" value={provider} onChange={e => choose(e.target.value)}>
          {[...new Set(['codex','opencode','deepseek',...(report?.providers.map(p => p.id) ?? [])])].map(id => <option key={id} value={id}>{name(id)}</option>)}
        </select>
        {['입력','출력'].map((v,i) => <label key={v}>{v} $ <input type="number" min="0" step="any" value={prices[provider]?.[i] ?? ''} onChange={e => {
          const pair = [...(prices[provider] ?? ['',''])]
          pair[i] = e.target.value
          const next = {...prices,[provider]:pair}
          setPrices(next)
          localStorage.setItem('wwg-usage-prices',JSON.stringify(next))
        }}/></label>)}
      </div>
    </details>
    <Limits />
  </>
}
