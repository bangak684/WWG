import { useEffect, useRef, useState } from 'react'
import { findIn } from './chatLogic'

// 대화 안에서 찾기. 화면에 그려진 글에서 찾아 칠하고(CSS 강조 API), Enter와 Shift+Enter로 옮겨 다닌다.
// shortcut: 접어 둔 작업 기록과 "이전 대화 더 보기" 뒤의 글은 그려지지 않아 찾지 못한다, 필요해지면 대화 항목에서 직접 찾아 펼친다
// at: ⌘F를 누른 때. 다시 누르면 입력 칸으로 돌아온다. version: 대화가 늘면 다시 찾는다
export function FindBar({ at, version, onClose }: { at: number; version: number; onClose: () => void }) {
  const [query, setQuery] = useState('')
  const [count, setCount] = useState(0)
  const [n, setN] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const ranges = useRef<Range[]>([])

  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [at])

  useEffect(() => {
    const root = document.querySelector('.thread-inner')
    const found: Range[] = []
    if (root && query) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.parentElement?.closest('button, summary')) continue // 단추와 접힌 묶음의 제목은 대화 글이 아니다
        for (const i of findIn(node.nodeValue ?? '', query)) {
          const range = new Range()
          range.setStart(node, i)
          range.setEnd(node, i + query.length)
          found.push(range)
        }
      }
    }
    ranges.current = found
    setCount(found.length)
    setN((old) => (old < found.length ? old : 0))
    CSS.highlights.set('find', new Highlight(...found))
  }, [query, version])

  useEffect(() => {
    const range = ranges.current[n]
    if (!range) {
      CSS.highlights.delete('find-now')
      return
    }
    CSS.highlights.set('find-now', new Highlight(range))
    range.startContainer.parentElement?.scrollIntoView({ block: 'center' })
  }, [n, count, query])

  useEffect(() => () => {
    CSS.highlights.delete('find')
    CSS.highlights.delete('find-now')
  }, [])

  const step = (delta: number) => count && setN((n + delta + count) % count)
  return (
    <div className="findbar" role="search">
      <input
        ref={input}
        aria-label="대화 안에서 찾기"
        placeholder="대화 안에서 찾기"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setN(0)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter') step(e.shiftKey ? -1 : 1)
          else if (e.key === 'Escape') onClose()
          else return
          e.preventDefault()
        }}
      />
      <span className="find-count" role="status">{query ? (count ? `${n + 1}/${count}` : '없음') : ''}</span>
      <button className="icon-button" aria-label="이전" title="이전 (⇧↩)" disabled={!count} onClick={() => step(-1)}>↑</button>
      <button className="icon-button" aria-label="다음" title="다음 (↩)" disabled={!count} onClick={() => step(1)}>↓</button>
      <button className="icon-button" aria-label="찾기 닫기" title="닫기 (esc)" onClick={onClose}>×</button>
    </div>
  )
}
