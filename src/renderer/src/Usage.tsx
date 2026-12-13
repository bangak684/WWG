import { useEffect, useRef, useState } from 'react'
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

// 폴더별, 프로바이더별로 오늘과 이번 달에 쓴 추정 비용과 토큰
export function UsageDialog({ providers, onClose }: { providers: ProviderView[]; onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null)
  const [report, setReport] = useState<UsageReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    box.current?.showModal()
    window.wwg.usage().then(setReport, (err) => setError(errorText(err)))
  }, [])
  return (
    <dialog ref={box} className="providers usage" aria-label="사용량" onClose={onClose}>
      <div className="providers-head">
        <h2>사용량</h2>
        <button className="icon-button" aria-label="닫기" onClick={() => box.current?.close()}>×</button>
      </div>
      <p className="none">WWG에서 돌린 세션의 추정 비용과 토큰입니다. 청구서가 아니며, 비용을 알려 주지 않는 에이전트는 빠집니다.</p>
      {error && <p className="notice" role="alert">{error}</p>}
      {report && report.folders.length === 0 && <p className="none">이번 달에 기록된 사용량이 없습니다.</p>}
      {report && report.folders.length > 0 && (
        <>
          <Table caption="폴더별" rows={report.folders} name={(id) => id.split('/').filter(Boolean).at(-1) ?? id} />
          <Table caption="프로바이더별" rows={report.providers} name={(id) => providers.find((p) => p.id === id)?.name ?? id} />
        </>
      )}
    </dialog>
  )
}
