import type { CliActivity, CliResult } from '../../shared/cli'
import { Copy } from './Copy'
import { Glyph } from './Mark'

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

export function CliActivityBar({ status, dismiss }: { status: CliActivity; dismiss: () => void }) {
  if (!status.action && !status.results.length) return null
  const results = status.results
  const issues = results.some(r => r.state === 'failed' || r.state === 'login')
  const counts = new Map<CliResult['state'], number>()
  for (const { state } of results) counts.set(state, (counts.get(state) ?? 0) + 1)
  return (
    <div className="cli-activity cli-report" role="status" data-issues={issues} data-running={!!status.action}>
      {status.action ? <>
        <span>{status.current ? status.current + ' · ' + (status.phase ?? '처리 중') + '…' : '관리할 항목 확인 중…'}</span>
        <progress aria-label="하네스 관리 진행률" value={results.length} max={status.total || 1} />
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
