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
      <p className="none">메인과 하위 에이전트가 같은 기준을 씁니다. 기본값은 400k입니다. CLI가 컨텍스트 사용량과 압축 명령을 제공할 때 다음 글을 보내기 전에 압축합니다.</p>
      <div className="form">
        <label>
          <span>컨텍스트 최대 길이 (토큰)</span>
          <select value={maxTokens} disabled={!current} onChange={(e) => save('maxTokens', e.target.value)}>
            <option value="">끄기</option>
            {/* 전에 100k 단위가 아닌 값으로 저장해 둔 것도 그대로 보여 준다 */}
            {maxTokens !== '' && !STEPS.includes(maxTokens) && <option value={maxTokens}>{maxTokens.toLocaleString()}</option>}
            {STEPS.map((n) => <option key={n} value={n}>{n / 1000}k</option>)}
          </select>
          <small>모델 자체의 컨텍스트 한도는 바뀌지 않습니다. CLI가 더 일찍 압축할 수도 있습니다.</small>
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
          <small>마지막 응답 뒤 이보다 오래 쉬어 캐시가 식었으면 압축합니다({IDLE_MIN_TOKENS.toLocaleString()} 토큰이 넘는 대화만). 기본은 꺼짐입니다. 비워 두면 시간 기준을 끕니다.</small>
        </label>
        {state.error && <p className="notice" role="alert">{state.error}</p>}
        {state.saved && draft === null && <span className="none" role="status">저장했습니다</span>}
      </div>
    </>
  )
}
