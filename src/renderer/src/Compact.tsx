import { useEffect, useState, type FormEvent } from 'react'
import { IDLE_MIN_TOKENS, MAX_IDLE_MINUTES, type CompactSettings } from '../../shared/compaction'
import { errorText } from './chatLogic'

// 최대 길이는 100k부터 1,000k까지 100k 단위로 고른다
const STEPS = Array.from({ length: 10 }, (_, i) => (i + 1) * 100_000)
const toText = (n: number | null) => (n === null ? '' : String(n))
const toNumber = (text: string) => (text.trim() ? Number(text) : null)

// 자동 압축 설정. 칸을 비우면 그 조건은 끈다. 범위는 입력 칸이 막고, 메인 프로세스가 한 번 더 본다
export function CompactSettingsForm() {
  const [maxTokens, setMaxTokens] = useState('')
  const [idleMinutes, setIdleMinutes] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const show = (s: CompactSettings) => {
    setMaxTokens(toText(s.maxTokens))
    setIdleMinutes(toText(s.idleMinutes))
    setLoaded(true)
  }
  useEffect(() => {
    window.wwg.compactSettings().then(show, (err) => setError(errorText(err)))
  }, [])
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    window.wwg.setCompactSettings({ maxTokens: toNumber(maxTokens), idleMinutes: toNumber(idleMinutes) }).then(() => setSaved(true), (err) => setError(errorText(err)))
  }
  return (
    <>
      <p className="none">Claude 세션에 글을 보낼 때 아래 조건에 맞으면 대화를 먼저 요약해 줄인 뒤 보냅니다. 칸을 비우면 그 조건은 끕니다.</p>
      <form className="provider-form" onSubmit={submit} onChange={() => setSaved(false)}>
        <label>
          <span>컨텍스트 최대 길이 (토큰)</span>
          <select value={maxTokens} disabled={!loaded} onChange={(e) => setMaxTokens(e.target.value)}>
            <option value="">끄기</option>
            {/* 전에 100k 단위가 아닌 값으로 저장해 둔 것도 그대로 보여 준다 */}
            {maxTokens && !STEPS.includes(Number(maxTokens)) && <option value={maxTokens}>{Number(maxTokens).toLocaleString()}</option>}
            {STEPS.map((n) => <option key={n} value={n}>{n / 1000}k</option>)}
          </select>
          <small>대화가 이 길이에 닿았으면 압축합니다. 모델의 한도보다 크게 잡으면 한도 근처에서 Claude Code가 스스로 압축합니다.</small>
        </label>
        <label>
          <span>쉰 시간 (분)</span>
          <input type="number" inputMode="numeric" min={1} max={MAX_IDLE_MINUTES} step={1} value={idleMinutes} disabled={!loaded} onChange={(e) => setIdleMinutes(e.target.value)} />
          <small>마지막 응답 뒤 이보다 오래 쉬어 캐시가 식었으면 압축합니다({IDLE_MIN_TOKENS.toLocaleString()} 토큰이 넘는 대화만). 캐시는 Claude 구독이면 1시간, API 키면 5분 유지됩니다.</small>
        </label>
        {error && <p className="notice" role="alert">{error}</p>}
        <div className="provider-actions">
          {saved && <span className="none" role="status">저장했습니다</span>}
          <button type="submit" className="button button-primary" disabled={!loaded}>저장</button>
        </div>
      </form>
    </>
  )
}
