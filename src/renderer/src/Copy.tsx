import { useEffect, useState } from 'react'
import { Glyph } from './Mark'

// 누르면 글을 클립보드에 넣고 잠깐 "복사됨"으로 바뀐다
export function Copy({ text, label = '복사', icon = false }: { text: () => string; label?: string; icon?: boolean }) {
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!done) return
    const timer = setTimeout(() => setDone(false), 1500)
    return () => clearTimeout(timer)
  }, [done])
  return (
    <button
      type="button"
      className={icon ? 'quiet copy-btn' : 'quiet'}
      onClick={() => navigator.clipboard.writeText(text()).then(() => setDone(true), () => {})}
    >
      {icon && <Glyph name={done ? 'check' : 'copy'} size={13} />}
      <span>{done ? '복사됨' : label}</span>
    </button>
  )
}
