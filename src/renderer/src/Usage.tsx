import { useEffect, useState } from 'react'
import { inTime, type CliLimits } from '../../shared/limits'
import type { AgentChoice } from '../../shared/types'
import { formatTotalCost, formatTokens, type Usage, type UsageReport, type UsageRow } from '../../shared/usage'
import { errorText } from './chatLogic'

const cells = (u: Usage) => (
  <>
    <td>{formatTotalCost(u)}</td>
    <td title={`입력 ${u.inputTokens.toLocaleString('ko-KR')} · 출력 ${u.outputTokens.toLocaleString('ko-KR')}`}>{formatTokens(u.inputTokens + u.outputTokens)}</td>
  </>
)

function Table({ caption, rows, name }: { caption: string; rows: UsageRow[]; name: (id: string) => string }) {
  return (
    <table className="usage-table">
      <caption>{caption}</caption>
      <thead>
        <tr><th scope="col" rowSpan={2}>이름</th><th scope="colgroup" colSpan={2}>오늘</th><th scope="colgroup" colSpan={2}>이번 달</th></tr>
        <tr><th scope="col">예상 금액</th><th scope="col">토큰 합계</th><th scope="col">예상 금액</th><th scope="col">토큰 합계</th></tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <th scope="row" title={r.id}>{name(r.id)}</th>
            {cells(r.today)}
            {cells(r.month)}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

// CLI별 구독 한도가 얼마나 남았는지. 각 CLI가 자기 로그인으로 조회한 값이다
function Limits() {
  const [list, setList] = useState<CliLimits[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const load = (force: boolean) => {
    setLoading(true)
    setError(null)
    window.wwg.limits(force).then(setList, (err) => setError(errorText(err))).finally(() => setLoading(false))
  }
  useEffect(() => load(false), [])
  const now = Date.now()
  return (
    <section className="limits" aria-label="구독 한도">
      <div className="limits-head">
        <h2>구독 한도</h2>
        <button className="quiet" disabled={loading} onClick={() => load(true)}>{loading ? '읽는 중…' : '새로 읽기'}</button>
      </div>
      {error && <p className="notice" role="alert">{error}</p>}
      {list?.map((cli) => (
        <div key={cli.id} className="limit-cli">
          <h3>{cli.name}{cli.plan && <span className="limit-plan">{cli.plan}</span>}</h3>
          {cli.note && <p className="none">{cli.note}</p>}
          {cli.windows.map((w) => (
            <div key={w.label} className={w.leftPercent <= 10 ? 'limit limit-low' : 'limit'}>
              <span className="limit-label">{w.label}</span>
              <meter min={0} max={100} value={w.leftPercent} aria-label={`${cli.name} ${w.label} 남은 한도`} />
              <span className="limit-left">{w.leftPercent}% 남음</span>
              <span className="limit-reset">{w.resetsAt !== null ? `${inTime(w.resetsAt, now)} 초기화` : ''}</span>
            </div>
          ))}
        </div>
      ))}
      <p className="none">Claude Code, Codex, Antigravity, Muse Code에 물어 본 값입니다. 다른 에이전트는 한도를 알려 주지 않습니다.</p>
    </section>
  )
}

export function UsageReportView({ clis }: { clis: AgentChoice[] }) {
  const [report, setReport] = useState<UsageReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    window.wwg.usage().then(setReport, (err) => setError(errorText(err)))
  }, [])
  return (
    <>
      <Limits />
      <h2 className="usage-title">WWG에서 쓴 양</h2>
      <p className="none">API 기준 예상 금액은 실제 구독 청구액과 다를 수 있습니다. CLI가 알려 준 달러 금액만 더하며, 금액이 없어도 토큰은 합계에 포함합니다.</p>
      {error && <p className="notice" role="alert">{error}</p>}
      {report && report.folders.length === 0 && <p className="none">이번 달에 기록된 사용량이 없습니다.</p>}
      {report && report.folders.length > 0 && (
        <>
          <Table caption="폴더별" rows={report.folders} name={(id) => id.split('/').filter(Boolean).at(-1) ?? id} />
          <Table caption="사용 CLI별" rows={report.providers} name={(id) => clis.find((c) => c.id === id)?.name ?? id} />
        </>
      )}
    </>
  )
}
