import { useEffect, useRef, useState } from 'react'
import { useBackdropClose } from './useBackdropClose'
import { StateDot } from './SessionList'
import { findSessions, foundId, palettePage, PALETTE_PAGE } from './shortcuts'
import type { AppState, Found } from './store'

// ⌘K: 모든 폴더의 세션을 제목으로 찾아 연다
export function Palette({ state, onPick, onClose }: { state: AppState; onPick: (found: Found) => void; onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null)
  const backdrop = useBackdropClose()
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [limit, setLimit] = useState(PALETTE_PAGE)
  useEffect(() => {
    box.current?.showModal()
  }, [])
  const results = findSessions(state, query)
  const { found, current } = palettePage(results, limit, selected)
  const id = found[current] && foundId(found[current])
  useEffect(() => {
    if (id) setSelected(id)
    box.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [id, current])
  const pick = (f: Found | undefined) => {
    if (!f) return
    onPick(f)
    box.current?.close()
  }
  return (
    <dialog ref={box} className="palette" aria-label="세션 찾기" onClose={onClose} {...backdrop}>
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
          setLimit(PALETTE_PAGE)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return // 한글 조합 중의 Enter는 글자를 확정할 뿐이다
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            if (results.length) {
              const next = (current + (e.key === 'ArrowDown' ? 1 : results.length - 1)) % results.length
              setSelected(foundId(results[next]))
              if (next >= found.length) setLimit(Math.ceil((next + 1) / PALETTE_PAGE) * PALETTE_PAGE)
            }
          } else if (e.key === 'Enter') {
            e.preventDefault()
            pick(found[current])
          }
        }}
      />
      <ul id="palette-list" role="listbox" aria-label="찾은 세션">
        {found.map((f, i) => (
          <li
            key={foundId(f)}
            id={`palette-${i}`}
            role="option"
            aria-selected={i === current}
            onMouseMove={() => setSelected(foundId(f))}
            onClick={() => pick(f)}
          >
            <StateDot state={f.row.state} />
            <span className="row-title">{f.row.title}</span>
            <span className="row-agent">{f.dir.split('/').filter(Boolean).at(-1)}</span>
          </li>
        ))}
      </ul>
      <div className="palette-foot">
        <span role="status">{found.length ? `총 ${results.length}개 중 ${found.length}개 표시` : '찾은 세션이 없습니다'}</span>
        {found.length < results.length && (
          <button className="button" onClick={() => {
            setLimit(found.length + PALETTE_PAGE)
            setSelected(foundId(results[found.length]))
            box.current?.querySelector('input')?.focus()
          }}>더 보기</button>
        )}
      </div>
    </dialog>
  )
}
