import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Entry, SessionView } from '../../shared/types'
import { clip, errorText, groupTurns, shouldSend, toolSummary, workSummary } from './chatLogic'
import { RequestCard } from './RequestCard'
import { STATE_LABEL, StateDot } from './SessionList'

const PAGE = 200 // 한 번에 그리는 대화 항목 수. 아주 긴 세션을 열어도 화면이 멈추지 않게 한다
const DETAIL_LIMIT = 20_000

// 원시 HTML 플러그인은 쓰지 않는다. 링크는 새 창 요청으로 바꿔서 메인 프로세스가 http/https만 브라우저로 넘긴다
const plugins = [remarkGfm]
const components: Components = { a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" /> }

const Prose = memo(function Prose({ text }: { text: string }) {
  return (
    <div className="prose">
      <Markdown remarkPlugins={plugins} components={components}>{text}</Markdown>
    </div>
  )
})

function ToolEntry({ entry }: { entry: Extract<Entry, { kind: 'tool' }> }) {
  const [open, setOpen] = useState(false) // 입력과 결과는 클 수 있어서 펼쳤을 때만 그린다
  return (
    <details className={entry.isError ? 'tool tool-failed' : 'tool'} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <span className="tool-name">{entry.name}</span>
        <span className="tool-summary">{toolSummary(entry.name, entry.input)}</span>
        {entry.isError && <span className="tool-state">오류</span>}
      </summary>
      {open && (
        <>
          <pre>{clip(JSON.stringify(entry.input, null, 2) ?? '', DETAIL_LIMIT)}</pre>
          {entry.result !== undefined && <pre className="tool-result">{entry.result}</pre>}
        </>
      )}
    </details>
  )
}

const EntryView = memo(function EntryView({ entry }: { entry: Entry }) {
  switch (entry.kind) {
    case 'user':
      return <div className="msg msg-user">{entry.text}</div>
    case 'assistant':
      return <Prose text={entry.text} />
    case 'tool':
      return <ToolEntry entry={entry} />
    case 'error':
      return <div className="msg msg-error">{entry.text}</div>
  }
})

// 한 턴의 도구 기록과 중간 글 묶음. 실행 중에는 펼쳐 두고, 끝나면 key가 바뀌어 접힌 채로 다시 시작한다
function Work({ entries, live }: { entries: Entry[]; live: boolean }) {
  const [open, setOpen] = useState(live) // 접혀 있을 때는 안쪽을 그리지 않는다
  const failed = entries.filter((e) => e.kind === 'tool' && e.isError).length
  return (
    <details className="work" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <span className="work-title">{live ? '작업 중' : '작업 기록'}</span>
        <span className="tool-summary">{workSummary(entries)}</span>
        {failed > 0 && <span className="tool-state">오류 {failed}</span>}
      </summary>
      {open && <div className="work-body">{entries.map((entry) => <EntryView key={entry.id} entry={entry} />)}</div>}
    </details>
  )
}

function Thread({ view }: { view: SessionView }) {
  const box = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const [shown, setShown] = useState(PAGE)
  const items = useMemo(() => groupTurns(view.entries.slice(-shown)), [view.entries, shown])
  const active = view.state === 'running' || view.state === 'requires_action'
  // 맨 아래를 보고 있을 때만 새 내용을 따라간다. 위로 올려 읽는 중에는 건드리지 않는다
  useLayoutEffect(() => {
    if (atBottom.current && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [view.entries, view.streamingText, view.pending])
  const hidden = Math.max(0, view.entries.length - shown)
  return (
    <div
      className="thread"
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget
        atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
      }}
    >
      <div className="thread-inner">
        {hidden > 0 && <button className="quiet" onClick={() => setShown(shown + PAGE)}>이전 대화 더 보기 ({hidden})</button>}
        {items.map((item) => {
          if (item.kind === 'entry') return <EntryView key={item.entry.id} entry={item.entry} />
          const live = active && item.current
          return <Work key={`${item.id}:${live}`} entries={item.entries} live={live} />
        })}
        {view.streamingText && <Prose text={view.streamingText} />}
        {view.pending.map((request) => <RequestCard key={request.id} sessionKey={view.key} request={request} />)}
      </div>
    </div>
  )
}

function Composer({ view }: { view: SessionView }) {
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const busy = useRef(false)
  const active = view.state === 'running' || view.state === 'requires_action'

  const submit = async () => {
    if (!text.trim() || busy.current) return
    busy.current = true
    setError(null)
    try {
      if (await window.wwg.send(view.key, text)) setText('') // 확인 창에서 취소하면 쓴 글을 남긴다
    } catch (err) {
      setError(errorText(err))
    } finally {
      busy.current = false
    }
  }

  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      {error && <p className="notice" role="alert">{error}</p>}
      <div className="composer-row">
        <textarea
          aria-label="메시지"
          placeholder="메시지 입력 (Enter 전송, Shift+Enter 줄바꿈)"
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (!shouldSend(e.nativeEvent)) return
            e.preventDefault()
            void submit()
          }}
        />
        {active && (
          <button type="button" className="button" title="⌘." onClick={() => window.wwg.interrupt(view.key).catch((err) => setError(errorText(err)))}>
            중단<kbd>⌘.</kbd>
          </button>
        )}
        <button type="submit" className="button button-primary" disabled={!text.trim()}>보내기</button>
      </div>
    </form>
  )
}

export function Chat({ view, title }: { view: SessionView | null; title: string }) {
  if (!view) {
    return (
      <main className="chat">
        <p className="empty">왼쪽에서 세션을 고르거나 새 세션을 시작하세요.</p>
      </main>
    )
  }
  return (
    <main className="chat">
      <header className="chat-head">
        <div className="chat-title">
          <h1>{title}</h1>
          <p title={view.dir}>{view.dir}</p>
        </div>
        <span className="chat-state">
          <StateDot state={view.state} />
          <span aria-hidden="true">{STATE_LABEL[view.state]}</span>
        </span>
      </header>
      {/* 세션을 바꾸면 스크롤 위치와 쓰던 글을 새로 시작한다 */}
      <Thread key={`thread:${view.key}`} view={view} />
      <Composer key={`composer:${view.key}`} view={view} />
    </main>
  )
}
