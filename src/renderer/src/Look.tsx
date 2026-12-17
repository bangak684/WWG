import { MODES, THEMES, type Look, type Mode } from '../../shared/themes'
import { isDark } from './applyLook'

const MODE_LABEL: Record<Mode, string> = { system: '시스템', light: '밝게', dark: '어둡게' }

// 색 테마와 밝기. 고르는 즉시 화면 전체에 반영된다
export function LookPicker({ look, onChange }: { look: Look; onChange: (look: Look) => void }) {
  const dark = isDark(look.mode)
  return (
    <>
      <fieldset className="look-themes">
        <legend>테마</legend>
        {THEMES.map((t) => {
          const c = dark ? t.dark : t.light
          return (
            <label key={t.id} className="look-theme">
              <input className="sr-only" type="radio" name="look-theme" checked={look.theme === t.id} onChange={() => onChange({ ...look, theme: t.id })} />
              {/* 그 테마로 본 작은 창: 왼쪽 목록, 오른쪽 요약, 사용자 글, 주 단추 */}
              <span className="look-preview" style={{ background: c.bg, borderColor: c.line }} aria-hidden="true">
                <span style={{ background: c.surface, borderColor: c.line }} />
                <span style={{ background: c.accentSoft }} />
                <span style={{ background: c.accent }} />
                <span style={{ background: c.surface, borderColor: c.line }} />
              </span>
              {t.name}
            </label>
          )
        })}
      </fieldset>
      <fieldset className="look-modes">
        <legend>밝기</legend>
        {MODES.map((m) => (
          <label key={m}>
            <input className="sr-only" type="radio" name="look-mode" checked={look.mode === m} onChange={() => onChange({ ...look, mode: m })} />
            {MODE_LABEL[m]}
          </label>
        ))}
      </fieldset>
    </>
  )
}
