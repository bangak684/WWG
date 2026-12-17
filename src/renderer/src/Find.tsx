import { useCallback, useEffect, useRef, useState } from 'react'
import { findIn, matchIndex } from './chatLogic'
import { Glyph } from './Mark'

type Hit = { node: Node; offset: number; range: Range }

function highlight(hit: Hit | undefined, move: boolean) {
  if (!hit) {
    CSS.highlights.delete('find-now')
    return
  }
  CSS.highlights.set('find-now', new Highlight(hit.range))
  if (!move) return
  // 도구 출력과 코드 블록 안에서도 일치한 줄이 보여야 한다.
  for (let el = hit.node.parentElement; el; el = el.parentElement) {
    if (!el.matches('pre, table, .thread')) continue
    const rect = hit.range.getBoundingClientRect()
    const box = el.getBoundingClientRect()
    if (rect.left < box.left || rect.right > box.right) el.scrollLeft += rect.left - box.left - 12
    el.scrollTop += rect.top - box.top - (el.clientHeight - rect.height) / 2
    if (el.matches('.thread')) break
  }
}

// shortcut: 접혀서 그려지지 않은 글은 찾지 않는다, 전체 검색이 필요해지면 대화 항목에서 찾아 펼친다
export function FindBar({ at, onClose }: { at: number; onClose: () => void }) {
  const [query, setQuery] = useState('')
  const [count, setCount] = useState(0)
  const [n, setN] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const hits = useRef<Hit[]>([])
  const index = useRef(0)
  const previous = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!previous.current && document.activeElement instanceof HTMLElement) previous.current = document.activeElement
    input.current?.focus()
    input.current?.select()
  }, [at])
  const close = useCallback(() => {
    onClose()
    previous.current?.focus({ preventScroll: true })
  }, [onClose])

  useEffect(() => {
    // 작업 기록을 직접 펼치면 초점이 찾기 줄 밖으로 나간다.
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented || document.querySelector('dialog[open]')) return
      e.preventDefault()
      close()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [close])

  useEffect(() => {
    const root = document.querySelector('.thread-inner')
    if (!root || !query) {
      hits.current = []
      index.current = 0
      setCount(0)
      setN(0)
      return
    }
    const scan = (move: boolean) => {
      const found: Hit[] = []
      const all = new Highlight()
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.parentElement?.closest('button, summary, details:not([open])')) continue
        for (const offset of findIn(node.nodeValue ?? '', query)) {
          const range = new Range()
          range.setStart(node, offset)
          range.setEnd(node, offset + query.length)
          found.push({ node, offset, range })
          all.add(range)
        }
      }
      const current = move ? 0 : matchIndex(found, hits.current[index.current], index.current)
      hits.current = found
      index.current = current
      setCount(found.length)
      setN(current)
      CSS.highlights.set('find', all)
      highlight(found[current], move)
    }
    scan(true)
    let timer: ReturnType<typeof setTimeout> | undefined
    const observer = new MutationObserver(() => {
      if (timer !== undefined) return
      timer = setTimeout(() => {
        timer = undefined
        scan(false)
      }, 150)
    })
    observer.observe(root, { subtree: true, childList: true, characterData: true, attributeFilter: ['open'] })
    return () => {
      observer.disconnect()
      clearTimeout(timer)
      CSS.highlights.delete('find')
      CSS.highlights.delete('find-now')
    }
  }, [query])

  const step = (delta: number) => {
    if (!count) return
    const current = (index.current + delta + count) % count
    index.current = current
    setN(current)
    highlight(hits.current[current], true)
  }
  return (
    <div className="findbar" role="search">
      <div className="findbar-field">
        <Glyph name="search" size={13} />
        <input
          ref={input}
          aria-label="펼친 대화에서 찾기"
          placeholder="펼친 대화에서 찾기"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
            e.preventDefault()
            step(e.shiftKey ? -1 : 1)
          }}
        />
        <span className="find-count" role="status">{query ? (count ? `${n + 1}/${count}` : '없음') : ''}</span>
      </div>
      <button className="icon-button" aria-label="이전" title="이전 (⇧↩)" disabled={!count} onClick={() => step(-1)}><Glyph name="arrowUp" size={14} /></button>
      <button className="icon-button" aria-label="다음" title="다음 (↩)" disabled={!count} onClick={() => step(1)}><Glyph name="arrowDown" size={14} /></button>
      <button className="icon-button" aria-label="찾기 닫기" title="닫기 (esc)" onClick={close}><Glyph name="close" size={14} /></button>
    </div>
  )
}
