import { useEffect, useState } from 'react'
import { areas, causes, type Diagnostic } from '../../shared/diagnostics'
import { errorText } from './chatLogic'
import { ConfirmButton } from './ConfirmButton'
import { Copy } from './Copy'
import type { Section } from './Settings'

const stamp = (item: Diagnostic) => new Date(item.at).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'medium' })
export function Diagnostics({ onSection }: { onSection: (section: Section) => void }) {
  const [rows, setRows] = useState<Diagnostic[] | null>(null)
  const [error, setError] = useState('')
  const refresh = () => {
    setError('')
    void window.wwg.diagnostics().then(setRows, (err) => setError(errorText(err)))
  }
  useEffect(refresh, [])
  return <>
    <p className="none">이 Mac에 최근 오류 100건의 시각과 유형만 보관합니다. 대화 내용, 경로, 오류 원문은 기록하지 않습니다.</p>
    <div className="diag-tools">
      <button className="button" onClick={refresh}>새로고침</button>
      <button className="button" onClick={() => onSection('providers')}>CLI 연결 확인</button>
      <button className="button" onClick={() => onSection('usage')}>사용 한도 보기</button>
      {!!rows?.length && <>
        <Copy label="기록 복사" text={() => rows.map((r) => [stamp(r), areas[r.area], causes[r.cause][0]].join(' · ')).join('\n')} />
        <ConfirmButton label="오류 기록 지우기" onConfirm={() => void window.wwg.clearDiagnostics().then(refresh, (err) => setError(errorText(err)))}>기록 지우기</ConfirmButton>
      </>}
    </div>
    {error && <p className="notice" role="alert">{error}</p>}
    {!error && !rows?.length && <p role="status" className="none">{rows ? '기록된 오류가 없습니다.' : '불러오는 중…'}</p>}
    {rows?.map((r, i) => <article className="diagnostic" key={i}>
      <strong>{causes[r.cause][0]}</strong><span>{areas[r.area]} · {stamp(r)}</span>
      <p>{causes[r.cause][1]}</p>
    </article>)}
  </>
}
