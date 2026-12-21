import { useEffect, useState } from 'react'
import { Glyph } from './Mark'

// 누르면 글을 클립보드에 넣고 잠깐 "복사됨"으로 바뀐다
export function Copy({ text, label = '복사', icon = false }: { text: () => string; label?: string; icon?: boolean }) {
  const [status, setStatus] = useState<'복사됨' | '복사 실패' | null>(null)
  useEffect(() => {
    if (!status) return
    const timer = setTimeout(() => setStatus(null), 1800)
    return () => clearTimeout(timer)
  }, [status])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text())
      setStatus('복사됨')
    } catch { setStatus('복사 실패') }
  }
  return (
    <button
      type="button"
      className={icon ? 'quiet copy-btn' : 'quiet'}
      onClick={copy}
    >
      {icon && <Glyph name={status === '복사됨' ? 'check' : 'copy'} size={13} />}
      <span aria-live="polite">{status ?? label}</span>
    </button>
  )
}
