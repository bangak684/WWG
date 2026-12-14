import { useEffect, useState } from 'react'

// 누르면 글을 클립보드에 넣고 잠깐 "복사됨"으로 바뀐다
export function Copy({ text, label = '복사' }: { text: () => string; label?: string }) {
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!done) return
    const timer = setTimeout(() => setDone(false), 1500)
    return () => clearTimeout(timer)
  }, [done])
  return <button type="button" className="quiet" onClick={() => navigator.clipboard.writeText(text()).then(() => setDone(true), () => {})}>{done ? '복사됨' : label}</button>
}
