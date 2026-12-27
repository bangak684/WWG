import { useEffect, useState } from 'react'
import { Glyph } from './Mark'
import { confirmUntil } from './store'

export function ConfirmButton({ label, title, children, disabled, onConfirm }: { label: string; title?: string; children: string; disabled?: boolean; onConfirm: () => void }) {
  const [until, setUntil] = useState<number | null>(null)
  useEffect(() => {
    if (until === null) return
    if (disabled) { setUntil(null); return }
    const timer = setTimeout(() => setUntil(null), until - Date.now())
    return () => clearTimeout(timer)
  }, [until, disabled])
  const armed = until !== null
  const icon = children === '×'
  const hint = `${label}. 3초 안에 다시 누르면 지웁니다.${title ? ` ${title}` : ''}`
  return (
    <button
      type="button"
      disabled={disabled}
      className={`${icon ? 'icon-button' : 'button'}${armed ? ' button-danger' : ''}`}
      title={armed ? hint : title ?? label}
      aria-label={armed ? hint : label}
      onBlur={() => setUntil(null)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.repeat) e.preventDefault()
      }}
      onClick={() => {
        const next = confirmUntil(until, Date.now())
        setUntil(next)
        if (next === null) onConfirm()
      }}
    >
      {armed && !icon ? '지울까요?' : icon ? <Glyph name="close" size={13} /> : children}
    </button>
  )
}
