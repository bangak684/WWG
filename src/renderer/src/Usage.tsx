import { useEffect, useState } from 'react'
import { inTime, type CliLimits } from '../../shared/limits'
import type { ProviderView } from '../../shared/providers'
import { formatCost, formatTokens, type Usage, type UsageReport, type UsageRow } from '../../shared/usage'
import { errorText } from './chatLogic'

const cell = (u: Usage) => (
  <td title={`입력 ${formatTokens(u.inputTokens)} · 출력 ${formatTokens(u.outputTokens)}`}>
    {formatCost(u.costUsd)}
    <small>{formatTokens(u.inputTokens + u.outputTokens)}</small>
  </td>
)

function Table({ caption, rows, name }: { caption: string; rows: UsageRow[]; name: (id: string) => string }) {
  return (
    <table className="usage-table">
      <caption>{caption}</caption>
      <thead>
        <tr><th scope="col">이름</th><th scope="col">오늘</th><th scope="col">이번 달</th></tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <th scope="row" title={r.id}>{name(r.id)}</th>
            {cell(r.today)}
            {cell(r.month)}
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

// 폴더별, 프로바이더별로 오늘과 이번 달에 쓴 추정 비용과 토큰
export function UsageReportView({ providers }: { providers: ProviderView[] }) {
  const [report, setReport] = useState<UsageReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    window.wwg.usage().then(setReport, (err) => setError(errorText(err)))
  }, [])
  return (
    <>
      <Limits />
      <h2 className="usage-title">WWG에서 쓴 양</h2>
      <p className="none">WWG에서 돌린 세션의 추정 비용과 토큰입니다. 청구서가 아니며, 비용을 알려 주지 않는 에이전트는 빠집니다.</p>
      {error && <p className="notice" role="alert">{error}</p>}
      {report && report.folders.length === 0 && <p className="none">이번 달에 기록된 사용량이 없습니다.</p>}
      {report && report.folders.length > 0 && (
        <>
          <Table caption="폴더별" rows={report.folders} name={(id) => id.split('/').filter(Boolean).at(-1) ?? id} />
          <Table caption="사용 CLI별" rows={report.providers} name={(id) => providers.find((p) => p.id === id)?.name ?? id} />
        </>
      )}
    </>
  )
}
