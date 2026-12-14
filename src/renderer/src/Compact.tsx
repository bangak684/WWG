import { useEffect, useState } from 'react'
import { IDLE_MIN_TOKENS, MAX_IDLE_MINUTES, type CompactSettings } from '../../shared/compaction'
import { errorText } from './chatLogic'
import { compactChange, compactResult, type CompactState } from './store'

// 최대 길이는 100k부터 1,000k까지 100k 단위로 고른다
const STEPS = Array.from({ length: 10 }, (_, i) => (i + 1) * 100_000)

// 자동 압축 설정. 칸을 비우면 그 조건은 끈다. 범위는 입력 칸이 막고, 메인 프로세스가 한 번 더 본다
export function CompactSettingsForm() {
  const [state, setState] = useState<CompactState>({ settings: null, pending: null, saved: false, error: null })
  const [draft, setDraft] = useState<string | null>(null)
  const current = state.pending ?? state.settings
  const maxTokens = current?.maxTokens ?? ''
  useEffect(() => {
    let live = true
    window.wwg.compactSettings().then(
      (settings) => live && setState((s) => ({ ...s, settings })),
      (err) => live && setState((s) => ({ ...s, error: errorText(err) })),
    )
    return () => { live = false }
  }, [])
  const save = (field: keyof CompactSettings, text: string | null) => {
    if (!current) return
    const next = compactChange(current, field, text)
    if (!next) return
    if (typeof next === 'string') {
      setState((s) => ({ ...s, saved: false, error: next }))
      return
    }
    setState((s) => ({ ...s, pending: next, saved: false, error: null }))
    window.wwg.setCompactSettings(next).then(
      (settings) => setState((s) => compactResult(s, next, settings)),
      (err) => setState((s) => compactResult(s, next, errorText(err))),
    )
  }
  const saveIdle = (input: HTMLInputElement) => {
    setDraft(null)
    // 숫자로 해석하지 못한 입력도 빈 문자열이 되므로 직접 비운 칸과 구분한다.
    save('idleMinutes', input.checkValidity() ? input.value : null)
  }
  return (
    <>
      <p className="none">Claude 세션에 글을 보낼 때 아래 조건에 맞으면 대화를 먼저 요약해 줄인 뒤 보냅니다. 최대 길이는 고르면 바로 적용됩니다. 쉰 시간은 칸을 떠나거나 Enter를 누르면 저장됩니다. 칸을 비우면 그 조건은 끕니다.</p>
      <div className="provider-form">
        <label>
          <span>컨텍스트 최대 길이 (토큰)</span>
          <select value={maxTokens} disabled={!current} onChange={(e) => save('maxTokens', e.target.value)}>
            <option value="">끄기</option>
            {/* 전에 100k 단위가 아닌 값으로 저장해 둔 것도 그대로 보여 준다 */}
            {maxTokens !== '' && !STEPS.includes(maxTokens) && <option value={maxTokens}>{maxTokens.toLocaleString()}</option>}
            {STEPS.map((n) => <option key={n} value={n}>{n / 1000}k</option>)}
          </select>
          <small>대화가 이 길이에 닿았으면 압축합니다. 모델의 한도보다 크게 잡으면 한도 근처에서 Claude Code가 스스로 압축합니다.</small>
        </label>
        <label>
          <span>쉰 시간 (분)</span>
          <input
            type="number" inputMode="numeric" min={1} max={MAX_IDLE_MINUTES} step={1}
            value={draft ?? current?.idleMinutes ?? ''} disabled={!current}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={(e) => saveIdle(e.currentTarget)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) saveIdle(e.currentTarget)
            }}
          />
          <small>마지막 응답 뒤 이보다 오래 쉬어 캐시가 식었으면 압축합니다({IDLE_MIN_TOKENS.toLocaleString()} 토큰이 넘는 대화만). 캐시는 Claude 구독이면 1시간, API 키면 5분 유지됩니다.</small>
        </label>
        {state.error && <p className="notice" role="alert">{state.error}</p>}
        {state.saved && draft === null && <span className="none" role="status">저장했습니다</span>}
      </div>
    </>
  )
}
