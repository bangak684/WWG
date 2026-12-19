import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Entry } from '../../shared/types'
import { Glyph } from './Mark'
import { questionsOf, searchQuestions, type QuestionRow } from './conversation'
import { useBackdropClose } from './useBackdropClose'

export function Outline({ entries, choose }: { entries: Entry[]; choose: (row: QuestionRow) => void }) {
  const rows = useMemo(() => questionsOf(entries), [entries])
  const [open, setOpen] = useState(false)
  if (!rows.length) return null
  return <>
    <button className="quiet question-index" title={'대화 목차 · 질문 ' + rows.length + '개'} aria-label="대화 목차"
      aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
      <Glyph name="outline" size={15} /><span>{rows.length}</span>
    </button>
    {open && <QuestionList rows={rows} choose={choose} close={() => setOpen(false)} />}
  </>
}

function QuestionList({ rows, choose, close }: {
  rows: QuestionRow[]; choose: (row: QuestionRow) => void; close: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const backdrop = useBackdropClose()
  const [filter, setFilter] = useState('')
  const results = useMemo(() => searchQuestions(rows, filter), [rows, filter])
  const [index, highlight] = useState(() => {
    const box = document.querySelector('.thread')
    const top = box?.getBoundingClientRect().top ?? 0
    const current = Array.from(box?.querySelectorAll<HTMLElement>('.msg-user[data-entry]') ?? []).findLast(e => e.getBoundingClientRect().top <= top + 64)
    const at = rows.findIndex(r => r.id === current?.dataset.entry)
    return at >= 0 ? at : rows.length - 1
  })
  const selected = Math.max(0, Math.min(results.length - 1, index))
  useLayoutEffect(() => { ref.current?.showModal() }, [])
  useLayoutEffect(() => {
    ref.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [selected, results])
  const go = (row?: QuestionRow) => {
    if (!row) return
    ref.current?.close()
    choose(row)
  }
  return createPortal(<dialog ref={ref} className="question-dialog" aria-label="대화 목차" {...backdrop} onClose={close}>
    <header><strong>대화 목차</strong><small aria-live="polite">{results.length} / {rows.length}</small>
      <button className="icon-button" aria-label="목차 닫기" onClick={() => ref.current?.close()}><Glyph name="close" /></button>
    </header>
    <label><Glyph name="search" size={15} />
      <input type="search" placeholder="질문과 답변 검색" aria-label="질문과 답변 검색" autoFocus value={filter}
        aria-controls="wwg-questions" aria-activedescendant={results.length ? 'question-' + selected : undefined}
        onChange={e => { setFilter(e.target.value); highlight(0) }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          if (e.key === 'Enter') { e.preventDefault(); go(results[selected]?.row) }
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            highlight(e.key === 'ArrowDown' ? Math.min(results.length - 1, selected + 1) : Math.max(0, selected - 1))
          }
        }} />
    </label>
    <div id="wwg-questions" role="listbox" aria-label="질문 목록">
      {!results.length && <p className="none">일치하는 대화가 없습니다.</p>}
      {results.map(({row, excerpt}, i) => <button type="button" role="option" id={'question-' + i} key={row.id}
        aria-selected={i === selected} onClick={() => go(row)}>
        <small>{row.number}</small>
        <span><span>{row.title.slice(0, 250)}</span>{excerpt && <small>{excerpt}</small>}</span>
      </button>)}
    </div>
  </dialog>, document.body)
}

type SelectionInfo = { id: string; text: string; left: number; top: number }
// 선택 영역과 단추는 같은 글에만 속한다. 도구 원문, 다른 대화, 입력창의 선택은 건드리지 않는다.
export function SelectionMenu({ quote, aside }: { quote: (text: string) => void; aside?: (id: string, text: string) => void }) {
  const [info, show] = useState<SelectionInfo>()
  useEffect(() => {
    const hide = () => show(undefined)
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') hide() }
    // 팝업 밖을 누르면 선택이 남아 있어도 바로 닫는다
    const outside = (e: PointerEvent) => {
      const target = e.target
      if (target instanceof Element && target.closest('.quote-actions')) return
      hide()
    }
    const update = () => {
      const selection = window.getSelection()
      if (!selection || selection.isCollapsed || selection.rangeCount !== 1 || document.querySelector('dialog[open]')) return hide()
      const range = selection.getRangeAt(0)
      const common = range.commonAncestorContainer
      const answer = (common instanceof Element ? common : common.parentElement)?.closest('.answer[data-entry] > .prose')
      const id = answer?.parentElement?.dataset.entry
      if (!id || !answer?.closest('.thread')) return hide()
      const rect = range.getBoundingClientRect()
      const left = Math.max(8, Math.min(window.innerWidth - 185, rect.left + rect.width / 2 - 80))
      const top = rect.top < 48 ? Math.min(window.innerHeight - 46, rect.bottom + 6) : rect.top - 42
      const text = selection.toString().trim()
      if (text) show({ id, text, left, top })
      else hide()
    }
    document.addEventListener('selectionchange', update)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('scroll', hide, true)
    window.addEventListener('resize', hide)
    window.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('selectionchange', update)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('scroll', hide, true)
      window.removeEventListener('resize', hide)
      window.removeEventListener('keydown', escape)
    }
  }, [])
  if (!info) return null
  const accept = (side: boolean) => {
    window.getSelection()?.removeAllRanges()
    show(undefined)
    if (side) aside?.(info.id, info.text)
    else quote(info.text)
  }
  return createPortal(<div className="quote-actions" role="group" aria-label="선택한 답변"
    style={{ left: info.left, top: info.top }} onMouseDown={e => e.preventDefault()}>
    <button className="quiet" onClick={() => accept(false)}><Glyph name="quote" size={12} />인용</button>
    {aside && <button className="quiet" onClick={() => accept(true)}><Glyph name="chat" size={12} />곁대화</button>}
  </div>, document.body)
}

export function Quoted({ quotes, remove }: { quotes: string[]; remove?: (index: number) => void }) {
  if (!quotes.length) return null
  return <span className="inline-quotes">
    {quotes.map((part,i) => <span className="inline-quote" key={i}>
      <Glyph name="quote" size={12} /><span title={part}>{part}</span>
      {remove && <button type="button" className="icon-button" aria-label={'인용 ' + (i + 1) + ' 빼기'} onClick={() => remove(i)}>
        <Glyph name="close" size={12} /></button>}
    </span>)}
  </span>
}
