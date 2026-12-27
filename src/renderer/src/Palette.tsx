import { useEffect, useMemo, useRef, useState } from 'react'
import { useBackdropClose } from './useBackdropClose'
import { quickActions, type QuickAction } from './quickActions'
import { Glyph } from './Mark'
import { StateDot } from './SessionList'
import { createSessionSearch, foundId, palettePage, PALETTE_PAGE } from './shortcuts'
import type { AgentChoice } from '../../shared/types'
import { agentName } from './workspace'
import type { AppState, Found } from './store'

// ⌘K: 모든 폴더의 세션을 제목으로 찾아 연다
export function Palette({ state, agents = [], onPick, onClose, runAction }: { state: AppState; runAction?: (key: QuickAction) => void; agents?: AgentChoice[]; onPick: (found: Found) => void; onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null)
  const backdrop = useBackdropClose()
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [limit, setLimit] = useState(PALETTE_PAGE)
  useEffect(() => {
    box.current?.showModal()
  }, [])
  const commands = !!runAction && query.trimStart().startsWith('>')
  const actions = commands ? quickActions(query.trimStart().slice(1)) : []
  const [actionIndex, setActionIndex] = useState(0)
  const run = (action: QuickAction) => { box.current?.close(); runAction?.(action) }
  const search = useMemo(() => createSessionSearch(state, agents),
    [state.remoteRows, state.rowVersion, state.lists, state.roleOverrides, state.workspaces, state.opening, state.unread, agents])
  const results = useMemo(() => commands ? [] : search(query), [commands, search, query])
  const { found, current } = palettePage(results, limit, selected)
  const id = found[current] && foundId(found[current])
  useEffect(() => {
    if (id) setSelected(id)
    box.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [id, current, actionIndex, commands])
  const pick = (f: Found | undefined) => {
    if (!f) return
    onPick(f)
    box.current?.close()
  }
  return (
    <dialog ref={box} className="palette" aria-label="세션 찾기" onClose={onClose} {...backdrop}>
      <div className="palette-input">
        <Glyph name="search" size={15} />
        <input
          type="text"
          role="combobox"
          aria-label="세션 제목, 폴더, CLI, 브랜치"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={commands && actions[actionIndex] ? 'action-' + actionIndex : found[current] ? `palette-${current}` : undefined}
          placeholder="제목, 폴더, CLI로 찾기 · >로 기능 검색"
          value={query}
          onChange={(e) => {
            setActionIndex(0)
            setQuery(e.target.value)
            setLimit(PALETTE_PAGE)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return // 한글 조합 중의 Enter는 글자를 확정할 뿐이다
            if (commands) {
              if (!actions.length) return
              if (e.key === 'Enter') { e.preventDefault(); run(actions[actionIndex][0]) }
              else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                setActionIndex((actionIndex + (e.key === 'ArrowDown' ? 1 : -1) + actions.length) % actions.length)
              }
              return
            }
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
      </div>
      <ul id="palette-list" role="listbox" aria-label="찾은 세션">
        {actions.map(([action, label, hint], i) => <li key={action} id={'action-' + i} role="option" aria-selected={actionIndex === i}
          onMouseMove={() => setActionIndex(i)} onClick={() => run(action)}>
          <span className="row-title">{label}</span><span className="row-agent">{hint}</span>
        </li>)}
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
            <span className="row-agent">{agentName(f.row.agent, agents)}</span>
            <span className="row-agent">{f.dir.split('/').filter(Boolean).at(-1)}</span>
          </li>
        ))}
      </ul>
      <div className="palette-foot">
        {runAction && <button className="quiet" onMouseDown={(e) => e.preventDefault()} onClick={() => {
          setQuery(commands ? '' : '>'); setActionIndex(0); box.current?.querySelector('input')?.focus()
        }}>{commands ? '세션 찾기' : '> 기능 찾기'}</button>}
        <span role="status">{commands ? '기능 ' + actions.length + '개' : found.length ? `총 ${results.length}개 중 ${found.length}개 표시` : '찾은 세션이 없습니다'}</span>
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
