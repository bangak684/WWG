import { useEffect, useRef, useState, type FormEvent } from 'react'
import { IDLE_MIN_TOKENS, MAX_IDLE_MINUTES, MAX_MAX_TOKENS, MIN_MAX_TOKENS, type CompactSettings } from '../../shared/compaction'
import { errorText } from './chatLogic'

const toText = (n: number | null) => (n === null ? '' : String(n))
const toNumber = (text: string) => (text.trim() ? Number(text) : null)

// 자동 압축 설정. 칸을 비우면 그 조건은 끈다. 범위는 입력 칸이 막고, 메인 프로세스가 한 번 더 본다
export function CompactDialog({ onClose }: { onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null)
  const [maxTokens, setMaxTokens] = useState('')
  const [idleMinutes, setIdleMinutes] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const show = (s: CompactSettings) => {
    setMaxTokens(toText(s.maxTokens))
    setIdleMinutes(toText(s.idleMinutes))
    setLoaded(true)
  }
  useEffect(() => {
    box.current?.showModal()
    window.wwg.compactSettings().then(show, (err) => setError(errorText(err)))
  }, [])
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    window.wwg.setCompactSettings({ maxTokens: toNumber(maxTokens), idleMinutes: toNumber(idleMinutes) }).then(() => box.current?.close(), (err) => setError(errorText(err)))
  }
  return (
    <dialog ref={box} className="providers" aria-label="자동 압축" onClose={onClose}>
      <div className="providers-head">
        <h2>자동 압축</h2>
        <button className="icon-button" aria-label="닫기" onClick={() => box.current?.close()}>×</button>
      </div>
      <p className="none">Claude 세션에 글을 보낼 때 아래 조건에 맞으면 대화를 먼저 요약해 줄인 뒤 보냅니다. 칸을 비우면 그 조건은 끕니다.</p>
      <form className="provider-form" onSubmit={submit}>
        <label>
          <span>컨텍스트 최대 길이 (토큰)</span>
          <input type="number" inputMode="numeric" min={MIN_MAX_TOKENS} max={MAX_MAX_TOKENS} step={1000} value={maxTokens} disabled={!loaded} onChange={(e) => setMaxTokens(e.target.value)} />
          <small>대화가 이 길이에 닿았으면 압축합니다. {MIN_MAX_TOKENS.toLocaleString()} 이상.</small>
        </label>
        <label>
          <span>쉰 시간 (분)</span>
          <input type="number" inputMode="numeric" min={1} max={MAX_IDLE_MINUTES} step={1} value={idleMinutes} disabled={!loaded} onChange={(e) => setIdleMinutes(e.target.value)} />
          <small>마지막 응답 뒤 이보다 오래 쉬어 캐시가 식었으면 압축합니다({IDLE_MIN_TOKENS.toLocaleString()} 토큰이 넘는 대화만). 캐시는 Claude 구독이면 1시간, API 키면 5분 유지됩니다.</small>
        </label>
        {error && <p className="notice" role="alert">{error}</p>}
        <div className="provider-actions">
          <button type="button" className="button" onClick={() => box.current?.close()}>취소</button>
          <button type="submit" className="button button-primary" disabled={!loaded}>저장</button>
        </div>
      </form>
    </dialog>
  )
}
