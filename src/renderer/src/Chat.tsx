import { memo, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { imageProblem } from '../../shared/attachments'
import { CLAUDE, type Entry, type SessionView } from '../../shared/types'
import { editDraft, draftAfterSend, initialDraft, type Draft, clip, elapsed, errorText, groupTurns, lastUserText, shouldSend, toMarkdown, toolSummary, workSummary } from './chatLogic'
import { FindBar } from './Find'
import { RequestCard } from './RequestCard'
import { OpenError, STATE_LABEL, StateDot } from './SessionList'
import { forkId, type AppState } from './store'

const PAGE = 200 // 한 번에 그리는 대화 항목 수. 아주 긴 세션을 열어도 화면이 멈추지 않게 한다
const DETAIL_LIMIT = 20_000

// 원시 HTML 플러그인은 쓰지 않는다. 링크는 새 창 요청으로 바꿔서 메인 프로세스가 http/https만 브라우저로 넘긴다
const plugins = [remarkGfm]

// 누르면 글을 클립보드에 넣고 잠깐 "복사됨"으로 바뀐다
function Copy({ text, label = '복사' }: { text: () => string; label?: string }) {
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!done) return
    const timer = setTimeout(() => setDone(false), 1500)
    return () => clearTimeout(timer)
  }, [done])
  return <button type="button" className="quiet" onClick={() => navigator.clipboard.writeText(text()).then(() => setDone(true), () => {})}>{done ? '복사됨' : label}</button>
}

// 코드 블록: 오른쪽 위에 복사 단추
function Code({ node: _node, ...props }: ComponentProps<'pre'> & { node?: unknown }) {
  const pre = useRef<HTMLPreElement>(null)
  return (
    <div className="code">
      <pre ref={pre} {...props} />
      <span className="msg-actions"><Copy text={() => pre.current?.textContent ?? ''} /></span>
    </div>
  )
}

const components: Components = { a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />, pre: Code }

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

// 사용자 글에서 할 수 있는 일. 없으면 단추를 그리지 않는다(다른 에이전트의 세션, 아직 기록이 없는 세션)
type Rewinds = { status: (entryId: string) => true | string | undefined; files: (entryId: string) => void; fork: (entryId: string) => void }

const EntryView = memo(function EntryView({ entry, rewinds }: { entry: Entry; rewinds?: Rewinds }) {
  switch (entry.kind) {
    case 'user': {
      const status = rewinds?.status(entry.id)
      return (
        <div className="msg msg-user">
          {entry.text}
          {entry.images ? <span className="msg-images">이미지 {entry.images}장</span> : null}
          {rewinds && (
            <span className="msg-actions">
              <button className="quiet" title="이 글을 보내기 전의 파일 상태로 되돌린다. 대화는 그대로 둔다" onClick={() => rewinds.files(entry.id)}>파일 되돌리기</button>
              <button className="quiet" disabled={status === true} title="이 글 앞까지의 대화로 새 세션을 열고, 이 글을 입력창에 채운다" onClick={() => rewinds.fork(entry.id)}>여기서 갈라내기</button>
            </span>
          )}
          {status === true && <div className="hint" role="status">여는 중…</div>}
          {typeof status === 'string' && <OpenError error={status} retry={() => rewinds?.fork(entry.id)} />}
        </div>
      )
    }
    case 'assistant':
      return (
        <div className="answer">
          <Prose text={entry.text} />
          <span className="msg-actions"><Copy text={() => entry.text} label="답 복사" /></span>
        </div>
      )
    case 'tool':
      return <ToolEntry entry={entry} />
    case 'error':
      return <div className="msg msg-error">{entry.text}</div>
    case 'note':
      return <p className="msg-note">{entry.text}</p>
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

function Thread({ view, rewinds }: { view: SessionView; rewinds?: Rewinds }) {
  const box = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const [away, setAway] = useState(false) // 위로 올려 읽는 중
  const lastUser = useRef(view.entries.findLast((e) => e.kind === 'user')?.id)
  const [shown, setShown] = useState(PAGE)
  const streaming = useDeferredValue(view.streamingText) // 긴 답을 받는 동안에도 입력과 스크롤이 밀리지 않게 한다
  const items = useMemo(() => groupTurns(view.entries.slice(-shown)), [view.entries, shown])
  const active = view.state === 'running' || view.state === 'requires_action'
  // 맨 아래를 보고 있을 때만 새 내용을 따라간다. 위로 올려 읽는 중에는 건드리지 않는다
  useLayoutEffect(() => {
    // 내가 방금 보낸 글은 어디를 읽고 있었든 따라간다
    const user = view.entries.findLast((e) => e.kind === 'user')?.id
    if (user !== lastUser.current) atBottom.current = true
    lastUser.current = user
    if (atBottom.current && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [view.entries, streaming, view.pending])
  const toBottom = () => {
    atBottom.current = true
    box.current?.scrollTo({ top: box.current.scrollHeight })
  }
  const hidden = Math.max(0, view.entries.length - shown)
  return (
    <div
      className="thread"
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget
        atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
        setAway(!atBottom.current)
      }}
    >
      <div className="thread-inner">
        {hidden > 0 && <button className="quiet" onClick={() => setShown(shown + PAGE)}>이전 대화 더 보기 ({hidden})</button>}
        {items.map((item) => {
          if (item.kind === 'entry') return <EntryView key={item.entry.id} entry={item.entry} rewinds={rewinds} />
          const live = active && item.current
          return <Work key={`${item.id}:${live}`} entries={item.entries} live={live} />
        })}
        {streaming && <Prose text={streaming} />}
        {/* 보내고 첫 글이 오기 전, 도구가 도는 동안에도 살아 있음을 보인다 */}
        {view.state === 'running' && !streaming && (
          <p className="thinking" role="status">
            <i /><i /><i />
            <span className={view.compacting ? undefined : 'sr-only'}>{view.compacting ? '대화를 압축하는 중' : '응답을 기다리는 중'}</span>
          </p>
        )}
        {view.pending.map((request) => <RequestCard key={request.id} sessionKey={view.key} request={request} />)}
      </div>
      {away && <div className="to-bottom"><button className="button" onClick={toBottom}>맨 아래로</button></div>}
    </div>
  )
}

// 전송이 끝날 때 이미 다른 세션을 보고 있거나 입력창이 다시 만들어졌을 수 있다.
// shortcut: 초안과 첨부는 앱을 끄면 사라진다, 재시작 뒤 복원이 필요해지면 파일에 저장한다
const drafts = new Map<string, Draft>()
const emptyDraft = initialDraft(undefined, '')
let nextId = 0
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
function saveDraft(key: string, draft: Draft) {
  drafts.set(key, draft)
  listeners.forEach((listener) => listener())
}

export function seedDraft(key: string, text: string) {
  saveDraft(key, initialDraft(drafts.get(key), text))
}

// 파일을 base64로 읽는다. data URL의 머리말은 뗀다
const readBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''))
    reader.onerror = () => reject(new Error('파일을 읽지 못했습니다.'))
    reader.readAsDataURL(file)
  })

function Composer({ view }: { view: SessionView }) {
  const current = () => drafts.get(view.key) ?? emptyDraft
  const { text, images, sending, error } = useSyncExternalStore(subscribe, current)
  const update = (patch: Partial<Draft>) => saveDraft(view.key, { ...current(), ...patch })
  const setText = (text: string) => saveDraft(view.key, editDraft(current(), text))
  const setError = (error: string | null) => update({ error })
  const picker = useRef<HTMLInputElement>(null)
  const active = view.state === 'running' || view.state === 'requires_action'

  // 이미지는 메시지에 붙이고, 그 밖의 파일은 경로를 글에 넣는다(에이전트가 그 경로를 읽는다)
  const attach = async (files: File[]) => {
    setError(null)
    const paths: string[] = []
    for (const file of files) {
      if (!file.type.startsWith('image/')) {
        const path = window.wwg.pathForFile(file)
        if (path) paths.push(path)
        continue
      }
      const problem = view.agent !== CLAUDE ? '이미지는 Claude 세션에서만 보낼 수 있습니다.' : imageProblem(file, current().images.length)
      if (problem) {
        setError(problem)
        continue
      }
      try {
        const data = await readBase64(file)
        const problem = imageProblem(file, current().images.length)
        if (problem) setError(problem)
        else update({ images: [...current().images, { id: nextId++, name: file.name || '이미지', mediaType: file.type, data }] })
      } catch (err) {
        setError(errorText(err))
      }
    }
    if (paths.length) setText([current().text.trimEnd(), ...paths].filter(Boolean).join(' ') + ' ')
  }

  const submit = async () => {
    const draft = current()
    if ((!draft.text.trim() && !draft.images.length) || draft.sending) return
    update({ sending: true, error: null })
    try {
      const payload = draft.images.map(({ mediaType, data }) => ({ mediaType, data }))
      const sent = payload.length ? await window.wwg.send(view.key, draft.text, payload) : await window.wwg.send(view.key, draft.text)
      saveDraft(view.key, draftAfterSend(current(), draft, sent))
    } catch (err) {
      saveDraft(view.key, draftAfterSend(current(), draft, false, errorText(err)))
    }
  }

  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault()
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return
        e.preventDefault()
        void attach([...e.dataTransfer.files])
      }}
    >
      {error && <p className="notice" role="alert">{error}</p>}
      {images.length > 0 && (
        <ul className="attached" aria-label="붙인 이미지">
          {images.map((img) => (
            <li key={img.id}>
              <img src={`data:${img.mediaType};base64,${img.data}`} alt={img.name} />
              <button type="button" className="icon-button" aria-label={`${img.name} 빼기`} onClick={() => update({ images: current().images.filter((i) => i !== img) })}>×</button>
            </li>
          ))}
        </ul>
      )}
      <div className="composer-row">
        {/* 끌어 놓기·붙여넣기와 같은 길로 간다. 이미지는 메시지에 붙고 그 밖의 파일은 경로가 글에 들어간다 */}
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const files = [...(e.target.files ?? [])]
            e.target.value = '' // 같은 파일을 다시 골라도 change가 오게 한다
            void attach(files)
          }}
        />
        <button type="button" className="button composer-add" aria-label="이미지나 파일 첨부" title="이미지나 파일 첨부" onClick={() => picker.current?.click()}>+</button>
        <textarea
          aria-label="메시지"
          placeholder="메시지 입력 (Enter 전송, Shift+Enter 줄바꿈, ↑ 지난 글, 이미지 붙여넣기)"
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            // 글 붙여넣기는 그대로 두고, 클립보드에 파일(스크린샷)이 있을 때만 가로챈다
            if (!e.clipboardData.files.length) return
            e.preventDefault()
            void attach([...e.clipboardData.files])
          }}
          onKeyDown={(e) => {
            // 빈 칸에서 ↑를 누르면 마지막으로 보낸 글을 다시 불러와 고쳐 보낼 수 있다
            if (e.key === 'ArrowUp' && !text && !e.nativeEvent.isComposing) {
              const last = lastUserText(view.entries)
              if (!last) return
              e.preventDefault()
              setText(last)
              return
            }
            if (!shouldSend(e.nativeEvent, view.pending.some((p) => p.kind === 'permission'))) return
            e.preventDefault()
            void submit()
          }}
        />
        {active && (
          <button type="button" className="button" title="⌘." onClick={() => window.wwg.interrupt(view.key).catch((err) => setError(errorText(err)))}>
            중단<kbd>⌘.</kbd>
          </button>
        )}
        <button type="submit" className="button button-primary" disabled={sending || (!text.trim() && !images.length)}>{sending ? '전송 중…' : '보내기'}</button>
      </div>
    </form>
  )
}

// 실행 중에 걸린 시간. 1초마다 다시 그린다
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return <span className="chat-elapsed">{elapsed(now - since)}</span>
}

// findAt: ⌘F를 누른 때(0이면 찾기 줄을 닫는다). onRewind, onFork는 App이 만들어 둔 것이라 바뀌지 않는다
export function Chat({ view, opening, title, findAt, onCloseFind, list, onToggleList, rail, onToggleRail, onRewind, onFork }: { view: SessionView; opening: AppState['opening']; title: string; findAt: number; onCloseFind: () => void; list: boolean; onToggleList: () => void; rail: boolean; onToggleRail: () => void; onRewind: (key: string, entryId: string) => void; onFork: (key: string, entryId: string) => void }) {
  const key = view.key
  const can = view.agent === CLAUDE && view.sessionId !== null
  const rewinds = useMemo(() => (key && can ? { status: (id: string) => opening[forkId(key, id)], files: (id: string) => onRewind(key, id), fork: (id: string) => onFork(key, id) } : undefined), [key, can, opening, onRewind, onFork])
  return (
    <main className="chat">
      <header className="chat-head">
        <button className="icon-button" aria-label="왼쪽 목록" aria-pressed={list} title={`왼쪽 목록 ${list ? '접기' : '펴기'} (⌘B)`} onClick={onToggleList}>
          <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
            <rect x="1.7" y="2.7" width="12.6" height="10.6" rx="2" />
            <path d="M5.8 2.7v10.6" />
          </svg>
        </button>
        <div className="chat-title">
          <h1>{title}</h1>
          <p title={view.dir}>{view.dir}</p>
        </div>
        {view.contextPercent !== null && <span className={view.contextPercent >= 80 ? 'chat-context chat-context-high' : 'chat-context'} title={view.agent === CLAUDE ? '컨텍스트 사용량. 길어지면 설정의 자동 압축이 줄입니다' : 'CLI가 알려 준 컨텍스트 사용량'}>컨텍스트 {Math.round(view.contextPercent)}%</span>}
        <span className="chat-state">
          <StateDot state={view.state} />
          <span aria-hidden="true">{view.compacting ? '압축 중' : STATE_LABEL[view.state]}</span>
          {view.state === 'running' && view.turnStartedAt !== undefined && <Elapsed key={view.turnStartedAt} since={view.turnStartedAt} />}
        </span>
        <span className="chat-copy" title="대화 전체를 Markdown으로 복사합니다(도구 기록은 뺍니다)"><Copy text={() => toMarkdown(title, view.entries)} label="대화 복사" /></span>
        <button className="icon-button" aria-label="오른쪽 요약" aria-pressed={rail} title={`오른쪽 요약 ${rail ? '접기' : '펴기'} (⌘⇧B)`} onClick={onToggleRail}>
          <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
            <rect x="1.7" y="2.7" width="12.6" height="10.6" rx="2" />
            <path d="M10.2 2.7v10.6" />
          </svg>
        </button>
      </header>
      {findAt > 0 && <FindBar key={`find:${view.key}`} at={findAt} version={view.entries.length} onClose={onCloseFind} />}
      <Thread key={`thread:${view.key}`} view={view} rewinds={rewinds} />
      <Composer key={`composer:${view.key}`} view={view} />
    </main>
  )
}
