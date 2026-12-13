import { useEffect, useRef, useState } from 'react'
import { StateDot } from './SessionList'
import { findSessions, type Found } from './shortcuts'
import type { AppState } from './store'

const SHOWN = 50

// ⌘K: 모든 폴더의 세션을 제목으로 찾아 연다
export function Palette({ state, onPick, onClose }: { state: AppState; onPick: (found: Found) => void; onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)
  useEffect(() => {
    box.current?.showModal()
  }, [])
  const found = findSessions(state, query).slice(0, SHOWN)
  const current = Math.min(at, found.length - 1)
  const pick = (f: Found | undefined) => {
    if (!f) return
    onPick(f)
    box.current?.close()
  }
  return (
    <dialog ref={box} className="palette" aria-label="세션 찾기" onClose={onClose} onClick={(e) => e.target === box.current && box.current.close()}>
      <input
        type="text"
        role="combobox"
        aria-label="세션 제목이나 폴더 이름"
        aria-expanded="true"
        aria-controls="palette-list"
        aria-activedescendant={found[current] ? `palette-${current}` : undefined}
        placeholder="세션 찾기"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setAt(0)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return // 한글 조합 중의 Enter는 글자를 확정할 뿐이다
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            if (found.length) setAt((current + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length)
          } else if (e.key === 'Enter') {
            e.preventDefault()
            pick(found[current])
          }
        }}
      />
      <ul id="palette-list" role="listbox" aria-label="찾은 세션">
        {found.map((f, i) => (
          <li
            key={`${f.dir}:${f.row.key ?? f.row.sessionId}`}
            id={`palette-${i}`}
            role="option"
            aria-selected={i === current}
            ref={i === current ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
            onMouseMove={() => setAt(i)}
            onClick={() => pick(f)}
          >
            <StateDot state={f.row.state} />
            <span className="row-title">{f.row.title}</span>
            <span className="row-agent">{f.dir.split('/').filter(Boolean).at(-1)}</span>
          </li>
        ))}
      </ul>
      {found.length === 0 && <p className="none">찾은 세션이 없습니다</p>}
    </dialog>
  )
}
