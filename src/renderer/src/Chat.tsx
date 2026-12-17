import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type ComponentProps } from 'react'
import Markdown, { defaultUrlTransform, type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { IMAGE_LIMIT } from '../../shared/attachments'
import { DESKTOP, DOT, FILE_LIMIT, chatAgent, STATUSES, type Job } from '../../shared/desk'
import { remoteMessage, remoteName, type RemoteActions } from './remoteSessions'
import { chatTranscript } from './deskHelpers'
import { IMAGE, type Ratio } from '../../shared/image-generation'
import { ImageStart, ImageControls, generationRequest, type EditImage } from './ImageChat'
import { ResultFile } from './DotChat'
import { Picture, PictureSession } from './Picture'
import { isLocalLink } from '../../shared/links'
import { FileLink, linkedChildren, linkedText, ReplyFiles, ResultLink, spacedLinks, webAddress } from './MessageLinks'
import { writtenPictures } from './pictureSource'
import { TurnMeter } from './TurnMeter'
import { contextLabels } from '../../shared/context-window'
import { isPicturePath } from '../../shared/pictures'
import { useImageDrop, type Dropped } from './imageDrop'
import { attachmentProblem, checkPicture, mediaOf, ReferenceThumb, UploadThumb } from './dropFiles'
import { CLAUDE, CLAUDE_PAUSED, PAUSED_MESSAGE, type Entry, type SessionView } from '../../shared/types'
import { freshSession, inputGuide, showStart, workOpen, readingRange, requestJump, restoreTop, threadStart, editDraft, draftAfterSend, initialDraft, type Draft, clip, elapsed, errorText, groupTurns, lastUserText, shouldSend, toMarkdown, toolSummary, workSummary } from './chatLogic'
import { causes, causeOf } from '../../shared/diagnostics'
import { Glyph, Mark } from './Mark'
import { templates } from './workspace'
import { discardDraft, getDraft, putDraft, sessionDraft } from './draftShelf'
import { Copy } from './Copy'
import { cliModelLabel } from './cli'
import { CliPicker, type PickerProps } from './CliPicker'
import { EffortSelect } from './EffortSelect'
import { FindBar } from './Find'
import { Recover } from './Recover'
import { focusRequest, RequestCard } from './RequestCard'
import { OpenError, STATE_LABEL, StateDot } from './SessionList'
import { rowFocusStep } from './shortcuts'
import { forkId, type Notice, type AppState } from './store'

const DETAIL_LIMIT = 20_000

// 원시 HTML 플러그인은 쓰지 않는다. 링크는 새 창 요청으로 바꿔서 메인 프로세스가 http/https만 브라우저로 넘긴다
const plugins = [remarkGfm]

// 코드 블록: 오른쪽 위에 복사 단추
function Code({ node: _node, ...props }: ComponentProps<'pre'> & { node?: unknown }) {
  const pre = useRef<HTMLPreElement>(null)
  return (
    <div className="code">
      <pre ref={pre} {...props} />
      <span className="msg-actions"><Copy text={() => pre.current?.textContent ?? ''} icon /></span>
    </div>
  )
}

// file:은 미리보기와 Finder 단추만 받는다. 웹 주소 외에는 앵커로 만들지 않는다.
function markdownUrl(url: string, key: string) {
  if (key === 'src' || (key === 'href' && (isLocalLink(url) || webAddress(url) || url.startsWith('sandbox:/mnt/data/')))) return url
  return defaultUrlTransform(url)
}

const components: Components = {
  a: ({ node, href, children, ...props }) => {
    if (!href) return <>{children}</>
    if (href.startsWith('sandbox:/mnt/data/')) return <ResultLink href={href}>{children}</ResultLink>
    const web = webAddress(href)
    if (!web && !isLocalLink(href)) return <>{children}</>
    const thumbnail = node?.children.some(n => n.type === 'element' && n.tagName === 'img')
    if (!thumbnail && isPicturePath(href)) return <Picture src={web ?? href} alt={typeof children === 'string' && children !== href ? children : undefined} />
    const label = thumbnail ? '링크 열기' : children
    return <>{thumbnail && <>{children} </>}{web
      ? <a {...props} href={web} target="_blank" rel="noreferrer">{label}</a>
      : <FileLink href={href}>{label}</FileLink>}</>
  },
  p: ({ node: _, children, ...props }) => <p {...props}>{linkedChildren(children)}</p>,
  li: ({ node: _, children, ...props }) => <li {...props}>{linkedChildren(children)}</li>,
  td: ({ node: _, children, ...props }) => <td {...props}>{linkedChildren(children)}</td>,
  img: ({ src, alt }) => <Picture src={typeof src === 'string' ? src : ''} alt={alt} />,
  pre: Code,
}

// 대화 상대가 보낸 Markdown은 표시하되 본문만으로 파일을 열거나 이미지를 내려받지 않는다.
const remoteComponents: Components = {
  pre: Code,
  p: ({ node: _, children, ...props }) => <p {...props}>{linkedChildren(children, false)}</p>,
  li: ({ node: _, children, ...props }) => <li {...props}>{linkedChildren(children, false)}</li>,
  a: ({ href, children }) => {
    if (href?.startsWith('sandbox:/mnt/data/')) return <ResultLink href={href}>{children}</ResultLink>
    const web = href && webAddress(href)
    return web ? <a href={web} target="_blank" rel="noreferrer">{children}</a> : <>{children}</>
  },
  img: ({ alt }) => <span>{alt || '이미지'}</span>,
}
export const RemoteReply = memo(function RemoteReply({ text, job }: { text: string; job?: Pick<Job, 'id' | 'artifacts'> }) {
  return <ReplyFiles.Provider value={job}>
    <div className="prose"><Markdown remarkPlugins={plugins} components={remoteComponents} urlTransform={markdownUrl}>{spacedLinks(text)}</Markdown></div>
  </ReplyFiles.Provider>
})

export const Prose = memo(function Prose({ text, streaming = false }: { text: string; streaming?: boolean }) {
  return (
    <div className="prose">
      <Markdown remarkPlugins={plugins} components={components} urlTransform={markdownUrl}>{spacedLinks(text)}</Markdown>
      {!streaming && writtenPictures(text).map((path) => <Picture key={path} src={path} />)}
    </div>
  )
})

function ToolEntry({ entry, tools }: { entry: Extract<Entry, { kind: 'tool' }>; tools: Set<string> }) {
  const [open, setOpen] = useState(() => tools.has(entry.id))
  return (
    <details data-entry={entry.id} className={entry.isError ? 'tool tool-failed' : 'tool'} open={open} onToggle={(e) => {
      const next = e.currentTarget.open
      if (next) tools.add(entry.id)
      else tools.delete(entry.id)
      setOpen(next)
    }}>
      <summary>
        <span className="disclosure-chevron" aria-hidden="true"><Glyph name="chevronRight" size={12} /></span>
        <span className="tool-name">{entry.name}</span>
        <span className="tool-summary">{toolSummary(entry.name, entry.input)}</span>
        {entry.isError && <span className="tool-state">오류</span>}
      </summary>
      {open && (
        <div className="tool-detail">
          <pre>{clip(JSON.stringify(entry.input, null, 2) ?? '', DETAIL_LIMIT)}</pre>
          {entry.result !== undefined && <pre className="tool-result">{entry.result}</pre>}
        </div>
      )}
    </details>
  )
}

// 사용자 글에서 할 수 있는 일. 없으면 단추를 그리지 않는다(다른 에이전트의 세션, 아직 기록이 없는 세션)
type Rewinds = { status: (entryId: string) => true | string | undefined; files: (entryId: string) => void; fork: (entryId: string) => void }

function Speaker({ name }: { name: string }) {
  return <div className="speaker"><Mark size={18} /><span>{name}</span></div>
}

const EntryView = memo(function EntryView({ entry, rewinds, tools, speaker }: { speaker?: string; entry: Entry; rewinds?: Rewinds; tools: Set<string> }) {
  switch (entry.kind) {
    case 'user': {
      const status = rewinds?.status(entry.id)
      return (
        <div data-entry={entry.id} className="msg msg-user">
          <div className="msg-user-body">
            {linkedText(entry.text)}
            {entry.previews?.length ? <span className="sent-pictures">{entry.previews.map((src, i) =>
              <Picture key={src} src={src} alt={'보낸 이미지 ' + (i + 1)} />)}</span>
              : entry.images ? <span className="msg-images">이미지 {entry.images}장</span> : null}
          </div>
          {(entry.text || rewinds) && (
            <span className="msg-actions">
              {entry.text && <Copy text={() => entry.text} label="내 글 복사" icon />}
              {rewinds && <>
                <button className="quiet" title="이 글을 보내기 전의 파일 상태로 되돌린다. 대화는 그대로 둔다" onClick={() => rewinds.files(entry.id)}>
                  <Glyph name="undo" size={12} />
                  <span>파일 되돌리기</span>
                </button>
                <button className="quiet" disabled={status === true} title="이 글 앞까지의 대화로 새 세션을 열고, 이 글을 입력창에 채운다" onClick={() => rewinds.fork(entry.id)}>
                  <Glyph name="fork" size={12} />
                  <span>여기서 갈라내기</span>
                </button>
              </>}
            </span>
          )}
          {status === true && <div className="hint" role="status">여는 중…</div>}
          {typeof status === 'string' && <OpenError error={status} retry={() => rewinds?.fork(entry.id)} />}
        </div>
      )
    }
    case 'assistant':
      if (entry.picture) return <div data-entry={entry.id}><Picture src={entry.picture} /></div>
      return (
        <div data-entry={entry.id} className="answer">
          {speaker && <Speaker name={speaker} />}
          <Prose text={entry.text} />
          <span className="msg-actions"><Copy text={() => entry.text} label="답 복사" icon /></span>
        </div>
      )
    case 'tool':
      return <ToolEntry entry={entry} tools={tools} />
    case 'error':
      return (
        <div data-entry={entry.id} className="msg msg-error">
          <Glyph name="alert" size={14} />
          <span>{entry.text}</span>
        </div>
      )
    case 'note':
      return <p data-entry={entry.id} className="msg-note">{entry.text}</p>
  }
})

// 한 턴의 도구 기록과 중간 글 묶음. 실행 중에는 펼쳐 두고, 끝나면 key가 바뀌어 접힌 채로 다시 시작한다
function Work({ entries, live, reading }: { entries: Entry[]; live: boolean; reading: Reading }) {
  const [open, setOpen] = useState(() => workOpen(entries, live, reading.work))
  const failed = entries.filter((e) => e.kind === 'tool' && e.isError).length
  return (
    <details data-entry={entries[0].id} className={live ? 'work work-live' : 'work'} open={open} onToggle={(e) => {
      const next = e.currentTarget.open
      if (!live) {
        if (next) reading.work.add(entries[0].id)
        else entries.forEach((entry) => reading.work.delete(entry.id))
      }
      setOpen(next)
    }}>
      <summary>
        <span className="disclosure-chevron" aria-hidden="true"><Glyph name="chevronRight" size={12} /></span>
        {live ? <span className="dot dot-running" aria-hidden="true" /> : <Glyph name="layers" size={13} />}
        <span className="work-title">{live ? '작업 중' : '작업 기록'}</span>
        <span className="tool-summary">{workSummary(entries)}</span>
        {failed > 0 && <span className="tool-state">오류 {failed}</span>}
      </summary>
      {open && <div className="work-body">{entries.map((entry) => <EntryView key={entry.id} entry={entry} tools={reading.tools} />)}</div>}
    </details>
  )
}

type Reading = {
  user?: string
  first?: string
  expanded: boolean
  work: Set<string>
  tools: Set<string>
  top?: number
  anchor?: { id: string; offset: number }
}

function Thread({ view, cli, model, rewinds, remote }: { remote?: RemoteActions; view: SessionView; cli: string; model: string; rewinds?: Rewinds }) {
  const box = useRef<HTMLDivElement>(null)
  const user = view.entries.findLast((entry) => entry.kind === 'user')?.id
  const saved = useRef<Reading | null>(null)
  if (!saved.current) saved.current = readings.get(view.key) ?? { user, expanded: false, work: new Set(), tools: new Set() }
  const reading = saved.current
  const [{ first, away }, setRange] = useState(() => readingRange(reading.first, reading.top !== undefined, reading.expanded))
  const [jump, setJump] = useState<ReturnType<typeof requestJump>>(null)
  const hidden = threadStart(view.entries, first)
  const streaming = useDeferredValue(view.streamingText)
  const items = useMemo(() => groupTurns(view.entries.slice(hidden)), [view.entries, hidden])
  const active = view.state === 'running' || view.state === 'requires_action'

  const checkRequests = useCallback(() => {
    if (!view.pending.length) {
      setJump(null)
      return
    }
    const el = box.current!
    const { top, bottom } = el.getBoundingClientRect()
    const cards = Array.from(el.querySelectorAll<HTMLElement>('[data-request]'), (card, i) => {
      const { top, bottom } = card.getBoundingClientRect()
      return { id: card.dataset.request!, kind: view.pending[i].kind, top, bottom }
    })
    const next = requestJump(cards, top, bottom)
    setJump((old) => old?.label === next?.label && old?.id === next?.id ? old : next)
  }, [view.pending])

  const remember = (el: HTMLElement, above: boolean) => {
    const next = readingRange(view.entries[hidden]?.id, above, reading.expanded)
    reading.first = next.first
    if (first !== next.first || away !== above) setRange(next)
    reading.top = above ? el.scrollTop : undefined
    reading.anchor = undefined
    if (!above) return
    const top = el.getBoundingClientRect().top
    for (const item of el.querySelectorAll<HTMLElement>('.thread-inner > [data-entry]')) {
      const rect = item.getBoundingClientRect()
      if (rect.bottom > top) {
        reading.anchor = { id: item.dataset.entry!, offset: rect.top - top }
        break
      }
    }
  }
  const toBottom = () => {
    const el = box.current!
    el.scrollTop = el.scrollHeight
    remember(el, false)
  }
  useLayoutEffect(() => {
    readings.set(view.key, reading)
    const el = box.current!
    if (reading.user !== user) {
      reading.user = user
      toBottom()
    }
    const restore = () => {
      const { top, anchor } = reading
      if (top === undefined) el.scrollTop = el.scrollHeight
      else {
        const item = anchor && el.querySelector<HTMLElement>(`[data-entry="${CSS.escape(anchor.id)}"]`)
        if (item && anchor) {
          const rect = item.getBoundingClientRect()
          el.scrollTop = restoreTop(el.scrollTop, rect.top - el.getBoundingClientRect().top, anchor.offset, rect.height)
        } else el.scrollTop = top
      }
      checkRequests()
    }
    restore()
    const resize = new ResizeObserver(restore)
    resize.observe(el)
    resize.observe(el.firstElementChild!)
    return () => resize.disconnect()
  }, [view.key, user, hidden, items, checkRequests, reading])

  const more = () => {
    remember(box.current!, true)
    reading.expanded = true
    reading.first = view.entries[threadStart(view.entries, reading.first, true)].id
    setRange({ first: reading.first, away: true })
  }
  const folder = view.dir.split('/').filter(Boolean).at(-1) ?? view.dir
  return (
    <div
      className="thread"
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget
        remember(el, el.scrollHeight - el.scrollTop - el.clientHeight >= 48)
        if (view.pending.length) checkRequests()
      }}
    >
      <div className="thread-inner">
        {showStart(view) && !streaming && (view.agent === IMAGE ? <ImageStart insert={(text) => insertDraft(view.key, text)} /> :
          <section className="chat-start" aria-label="새 세션">
            <Mark size={44} />
            <h2>{cli}로 시작합니다</h2>
            {remote ? (
              <p className="start-sub">{remote.info.connected ? '메시지와 선택한 첨부 파일을 보냅니다.' : '연결 설정을 마치면 메시지를 보낼 수 있습니다.'}</p>
            ) : (
              <div className="start-meta">
                <span title={view.dir}><Glyph name="folder" size={13} />{folder}</span>
                {view.git?.branch && <span><Glyph name="branch" size={13} />{view.git.branch}</span>}
                <span><Glyph name="cpu" size={13} />{model}</span>
              </div>
            )}
            <div className="starters">
              {remote ? <>
                <button onClick={() => remote.open(remote.info.agent === DOT ? DESKTOP : DOT)}>
                  <span>{remoteName(remote.info.agent === DOT ? DESKTOP : DOT)}로 시작</span>
                  <Glyph name="arrow" size={13} />
                </button>
                <button onClick={remote.connect}>
                  <span>연결 설정</span>
                  <Glyph name="arrow" size={13} />
                </button>
              </> : templates.map(([name, text]) => (
                <button key={name} title={text} onClick={() => insertDraft(view.key, text)}>
                  <span>{name}</span>
                  <Glyph name="arrow" size={13} />
                </button>
              ))}
            </div>
            {!remote && <p className="start-footnote">이미지를 대화창에 끌어 놓거나 ⌘V로 붙여넣을 수 있습니다.</p>}
          </section>
        )}
        {hidden > 0 && <button className="quiet thread-more" onClick={more}>이전 대화 더 보기 ({hidden})</button>}
        <PictureSession.Provider value={remote ? '' : view.key}>
          {items.map((item, index) => {
            const previous = items[index - 1]
            const speaker = previous?.kind === 'entry' && previous.entry.kind === 'assistant' ? undefined : cli
            if (remote && item.kind === 'entry') {
              const e = item.entry
              // 원격 Markdown에서 로컬 경로나 외부 이미지 주소를 자동으로 불러오지 않는다.
              if (e.kind === 'assistant') return <div className="answer" data-entry={e.id} key={e.id}>
                {speaker && <Speaker name={speaker} />}
                <RemoteReply text={e.text} job={remote.info.turns.find(j => j.id + ':reply' === e.id)} />
                <span className="msg-actions"><Copy text={() => e.text} label="답 복사" icon /></span>
              </div>
              if (e.kind === 'note' && e.id.endsWith(':files')) {
                const job = remote.info.turns.find((j) => j.id === e.id.slice(0, -6))
                return <div key={e.id} data-entry={e.id}>{job?.artifacts.map((f) => <ResultFile key={f.id} job={job} file={f}
                  auto={job.agent === IMAGE && job === remote.info.turns.find((turn) => turn.artifacts.length)}
                  edit={job.agent === IMAGE && !active ? (j, file) => chooseReference(view.key, j.id, file) : undefined} />)}</div>
              }
            }
            if (item.kind === 'entry') return <EntryView key={item.entry.id} entry={item.entry} speaker={speaker} rewinds={rewinds} tools={reading.tools} />
            const live = active && item.current
            return <Work key={`${item.id}:${live}`} entries={item.entries} live={live} reading={reading} />
          })}
          {streaming && (
            <div className="answer">
              {view.entries.at(-1)?.kind !== 'assistant' && <Speaker name={cli} />}
              <Prose text={streaming} streaming />
            </div>
          )}
        </PictureSession.Provider>
        {/* 보내고 첫 글이 오기 전, 도구가 도는 동안에도 살아 있음을 보인다 */}
        {view.state === 'running' && !streaming && (
          <p className="thinking" role="status">
            <i /><i /><i />
            {remote?.info.agent === IMAGE ? <span>{remote.info.turns[0]?.status === 'starting' ? 'ChatGPT에 이미지 요청을 전달하고 있습니다' : '이미지를 만들고 있습니다'}</span> : remote && <span>{remote.info.turns[0]?.status === 'queued' ? '수신 대기 중' : '응답을 작성하고 있습니다'}</span>}
            <span className={view.compacting ? undefined : 'sr-only'}>{view.compacting ? '대화를 압축하는 중' : '응답을 기다리는 중'}</span>
          </p>
        )}
        {view.pending.map((request) => <RequestCard key={request.id} sessionKey={view.key} request={request} />)}
      </div>
      {(jump || away) && (
        <div className="to-bottom" role="status">
          {jump ? <button className="button button-wait" onClick={() => focusRequest(jump.id)}>{jump.label}</button>
            : <button className="button" onClick={toBottom}><Glyph name="arrowDown" size={13} />맨 아래로</button>}
        </div>
      )}
    </div>
  )
}

// 전송이 끝날 때 이미 다른 세션을 보고 있거나 입력창이 다시 만들어졌을 수 있다.
// sessionId가 첫 글 이후에 정해지는 CLI가 있다. 화면 키와 암호화한 초안의 id를 따로 연결한다.
const bindings = new Map<string, { id: string; dir: string; title: string; agent: string; session: string | null }>()
export function taskSeed(key: string) { return drafts.get(key)?.text ?? '' }
export function bindDraft(v: SessionView) {
  if (chatAgent(v.agent)) {
    const session = freshSession(v) ? null : v.key.slice('chat:'.length)
    const id = 'chat:' + (session ?? v.agent)
    bindings.set(v.key, { id, agent: v.agent, dir: '', title: v.title, session })
    const stored = getDraft(id)
    if (stored && !drafts.has(v.key)) seedDraft(v.key, stored.text)
    return
  }
  const session = freshSession(v) ? null : v.sessionId
  const stored = sessionDraft(v)
  const old = bindings.get(v.key)
  const id = stored?.id ?? old?.id ?? 'session:' + v.key
  bindings.set(v.key, { id, agent: v.agent, dir: v.dir, title: v.title, session })
  const draft = drafts.get(v.key)
  if (!draft && stored) seedDraft(v.key, stored.text)
  else if (draft?.text && (!old || old.session !== session || old.agent !== v.agent)) saveDraft(v.key, draft)
}
export function eraseDraft(id: string) {
  const item = getDraft(id)
  if (item) discardDraft(item)
  for (const [key, b] of bindings) if (b.id === id) {
    const draft = drafts.get(key)
    if (draft && !draft.sending) saveDraft(key, editDraft(draft, ''))
  }
}
export function recoverDraft(v: SessionView, id: string) {
  const item = getDraft(id)
  if (!item) return
  bindDraft(v)
  const draft = drafts.get(v.key)
  if (draft?.text && draft.text !== item.text) throw new Error('이미 작성 중인 글이 있습니다. 초안 내용을 복사해 주세요.')
  saveDraft(v.key, editDraft(draft ?? emptyDraft, item.text))
  if (bindings.get(v.key)?.id !== id) discardDraft(item)
}
const drafts = new Map<string, Draft>()
const readings = new Map<string, Reading>()
const emptyDraft = initialDraft(undefined, '')
let nextId = 0
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
function saveDraft(key: string, draft: Draft) {
  drafts.set(key, draft)
  const meta = bindings.get(key)
  if (meta && !draft.sending) putDraft({ ...meta, kind: chatAgent(meta.agent) ? 'chat' : 'session', text: draft.text })
  listeners.forEach((listener) => listener())
}

export function seedDraft(key: string, text: string) {
  saveDraft(key, initialDraft(drafts.get(key), text))
}

export function moveDraft(from: string, to: string) {
  const draft = drafts.get(from)
  if (!draft?.text || draft.sending || drafts.has(to)) return
  seedDraft(to, draft.text)
  saveDraft(from, editDraft(draft, ''))
}

function chooseReference(key: string, jobId: string, file: Parameters<EditImage>[1]) {
  const previous = drafts.get(key) ?? emptyDraft
  if (previous.sending || previous.reading) return
  if (previous.files?.length) saveDraft(key, { ...previous, error: '기존 참고 이미지를 뺀 뒤 다시 선택하세요.' })
  else saveDraft(key, { ...previous, files: [{ ...file, fromJob: jobId }], error: null })
  document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus()
}

function insertDraft(key: string, text: string) {
  const old = drafts.get(key) ?? emptyDraft
  if (old.sending) return
  saveDraft(key, editDraft(old, old.text ? old.text + '\n' + text : text))
  document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus()
}

function Failure({ view, onDiagnostics }: { view: SessionView; onDiagnostics?: () => void }) {
  const entry = view.entries.findLast((item) => item.kind === 'error')
  const cause = causeOf(entry?.text ?? '')
  const last = lastUserText(view.entries)
  return (
    <div className="failure" role="status">
      <span className="failure-icon" aria-hidden="true"><Glyph name="alert" size={15} /></span>
      <div className="failure-copy"><strong>{causes[cause][0]}</strong><span>{causes[cause][1]}</span></div>
      <div className="failure-actions">
        {last && <button className="button button-small" onClick={() => insertDraft(view.key, last)}>지난 글 불러오기</button>}
        <button className="button button-small" onClick={onDiagnostics}>오류 기록</button>
      </div>
    </div>
  )
}

// 원본을 한 장씩 전달하고 마지막에 번호만 모아 보낸다. 중간에 실패하면 임시 데이터도 비운다.
async function prepareImage(file: File, tokens: string[]) {
  const token = await window.wwg.stageImage(new Uint8Array(await file.arrayBuffer()))
  tokens.push(token)
  return token
}

function draftError(key: string, error: string) {
  saveDraft(key, { ...(drafts.get(key) ?? emptyDraft), error })
}

async function attachToDraft(view: SessionView, batch: Dropped) {
  const key = view.key
  const current = () => drafts.get(key) ?? emptyDraft
  const before = current()
  if (before.sending || before.reading) return draftError(key, '현재 파일 처리가 끝난 뒤 다시 놓으세요.')
  const image = view.agent === IMAGE
  const remote = chatAgent(view.agent)
  if (remote && (view.state === 'running' || view.state === 'requires_action')) return draftError(key, '응답이 끝난 뒤 첨부하세요.')
  if (batch.result && image) {
    const { job, file } = batch.result
    chooseReference(key, job, file)
    return
  }
  const files = batch.files
  if (!files.length) return
  const count = remote ? before.files?.length ?? 0 : before.images.length
  const problem = attachmentProblem(files, image ? 'image' : remote ? 'remote' : 'chat', count)
  if (problem) return draftError(key, problem)
  saveDraft(key, { ...before, reading: true, error: null })
  try {
    const paths: string[] = []
    const images: Draft['images'] = []
    for (const file of files) {
      const mediaType = mediaOf(file)
      if (!mediaType.startsWith('image/')) {
        if (!remote) {
          const path = window.wwg.pathForFile(file)
          if (!path) throw new Error('파일 경로를 확인할 수 없습니다. Finder에서 파일을 끌어 놓으세요.')
          paths.push(path)
        }
        continue
      }
      await checkPicture(file)
      if (!remote) images.push({ id: nextId++, name: file.name || '이미지', size: file.size, upload: file })
    }
    const d = current()
    if (remote) {
      const uploads = files.map(file => ({ id: crypto.randomUUID(), name: file.name || '이미지', size: file.size, upload: file }))
      saveDraft(key, { ...d, files: [...(d.files ?? []), ...uploads], reading: false, error: null })
    } else {
      const next = paths.length ? editDraft(d, [d.text.trimEnd(), ...paths].filter(Boolean).join(' ') + ' ') : d
      saveDraft(key, { ...next, images: [...d.images, ...images], reading: false, error: null })
    }
    const box = document.querySelector<HTMLTextAreaElement>('.composer textarea')
    if (box?.dataset.draft === key && !document.querySelector('dialog[open]')) box.focus({ preventScroll: true })
  } catch (err) { saveDraft(key, { ...current(), reading: false, error: errorText(err) }) }
}

export function NoticeBar({ item, onClose }: { item: Notice; onClose: (item: Notice) => void }) {
  useEffect(() => {
    if (item.kind === 'error') return
    const timer = setTimeout(() => onClose(item), 5000)
    return () => clearTimeout(timer)
  }, [item, onClose])
  return (
    <div className={`notice notice-bar notice-${item.kind}`}>
      {item.kind === 'error' && <Glyph name="alert" size={14} />}
      {item.kind === 'success' && <Glyph name="checkCircle" size={14} />}
      <span role={item.kind === 'error' ? 'alert' : 'status'} title={item.text}>{item.text}</span>
      {item.retry && <button type="button" className="button button-small" onClick={() => { onClose(item); item.retry?.() }}>다시 시도</button>}
      <button type="button" className="icon-button" aria-label="알림 닫기" onClick={() => onClose(item)}>
        <Glyph name="close" size={13} />
      </button>
    </div>
  )
}

function Composer({ view, cli, notice, choices, choosing, setChoosing, remote }: { remote?: RemoteActions; view: SessionView; cli: string; notice: ReactNode; choices: PickerProps; choosing: boolean; setChoosing: (open: boolean) => void }) {
  const box = useRef<HTMLTextAreaElement>(null)
  // 찾기 줄이 열려 있다면 이전 초점으로 이 입력창을 기억할 수 있게 먼저 둔다.
  useLayoutEffect(() => {
    if (!document.querySelector('dialog[open]')) box.current?.focus({ preventScroll: true })
  }, [])
  useLayoutEffect(() => bindDraft(view), [view.key, view.sessionId, view.agent, view.entries.length > 0])
  const current = () => drafts.get(view.key) ?? emptyDraft
  const { text, images, files = [], sending, reading, error } = useSyncExternalStore(subscribe, current, current)
  const image = view.agent === IMAGE
  const [ratio, setRatio] = useState<Ratio>('auto')
  const guide = inputGuide(view.imageInput)
  const update = (patch: Partial<Draft>) => saveDraft(view.key, { ...current(), ...patch })
  const setText = (text: string) => saveDraft(view.key, editDraft(current(), text))
  const setError = (error: string | null) => update({ error })
  const picker = useRef<HTMLInputElement>(null)
  const active = view.state === 'running' || view.state === 'requires_action'
  const useDot = /^\/dot(?:\s|$)/i.test(text)
  const hasEffort = !remote && view.effortChoices.length > 0
  const fullLabel = cliModelLabel(cli, view.model, choices.models, view)
  const buttonLabel = hasEffort ? cliModelLabel(cli, view.model, choices.models) : fullLabel

  const last = remote?.info.turns[0]
  const waiting = last?.status === 'waiting'
  const limit = image ? 32000 : remote ? active ? 4000 : 32000 : undefined
  const attachRemote = async () => {
    if (!remote || active || sending) return
    try {
      const picked = await window.wwg.deskFiles()
      const next = [...(current().files ?? []), ...picked]
      if (next.length > 6) throw new Error('한 번에 6개까지 첨부할 수 있습니다.')
      update({ files: next, error: null })
    } catch (err) { setError(errorText(err)) }
  }
  const attach = (files: File[]) => attachToDraft(view, { files })
  const submit = async () => {
    const draft = current()
    if ((!draft.text.trim() && !draft.images.length) || draft.sending || draft.reading) return
    if (image && (active || !remote?.info.connected)) return
    update({ sending: true, error: null })
    const tokens: string[] = []
    try {
      if (remote) {
        const attached = draft.files ?? []
        const action = image ? await generationRequest(draft, ratio, remote.info.thread)
          : remoteMessage(remote.info, draft.text, attached.map((f) => f.id))
        if (action.type === 'chat') {
          action.files = attached.filter((f) => !f.upload).map((f) => f.id)
          action.uploads = []
          for (const f of attached) if (f.upload) {
            action.uploads.push(f.upload.size > FILE_LIMIT
              ? { name: f.name, token: await prepareImage(f.upload, tokens) }
              : { name: f.name, bytes: new Uint8Array(await f.upload.arrayBuffer()) })
          }
        }
        const result = await window.wwg.desk(action)
        saveDraft(view.key, draftAfterSend(current(), draft, true))
        remote.sent(result)
        return
      }
      for (const img of draft.images) await prepareImage(img.upload, tokens)
      const sent = tokens.length ? await window.wwg.send(view.key, draft.text, { tokens }) : await window.wwg.send(view.key, draft.text)
      saveDraft(view.key, draftAfterSend(current(), draft, sent))
    } catch (err) {
      if (tokens.length) void window.wwg.discardImages(tokens).catch(() => {})
      saveDraft(view.key, draftAfterSend(current(), draft, false, errorText(err)))
    }
  }

  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault()
        if (!choosing) void submit()
      }}
    >
      {error ? <NoticeBar item={{ kind: 'error', text: error }} onClose={() => setError(null)} /> : notice}
      {(!remote || (image && view.turnUsage)) && view.turnId && <TurnMeter key={view.turnId} id={view.turnId} view={view} />}
      {reading && <p className="hint" role="status">첨부 파일 확인 중…</p>}
      {image && remote && <div className="image-explain" role="status">
        {remote.link?.ready ? 'ChatGPT 로그인 · Codex 한도 사용' : remote.link?.message || 'ChatGPT 로그인 확인 중…'}
      </div>}
      {remote && files.map((f) => (
        <div key={f.id} className="desk-file">
          <ReferenceThumb file={f} />
          <strong title={f.name}>{image ? (f.fromJob ? '수정할 이미지 · ' : '참고 이미지 · ') : ''}{f.name}</strong>
          <button type="button" disabled={sending} className="quiet" onClick={() => update({ files: files.filter((i) => i !== f) })}>빼기</button>
        </div>
      ))}
      {images.length > 0 && (
        <ul className="attached" aria-label="붙인 이미지">
          {images.map((img) => (
            <li key={img.id} title={img.name}>
              <UploadThumb file={img.upload} />
              <span className="attached-meta"><strong>{img.name}</strong>
                <small>{view.imageInput === false ? '이미지 파일' : '이미지'} · {(img.size < 1024 ** 2 ? Math.max(1, Math.ceil(img.size / 1024)).toLocaleString('ko-KR') + ' KB' : (img.size / 1024 ** 2).toFixed(1) + ' MB')}</small></span>
              <button type="button" disabled={sending} className="icon-button" aria-label={`${img.name} 빼기`} onClick={() => update({ images: current().images.filter((i) => i !== img) })}>
                <Glyph name="close" size={11} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {images.length > 0 && view.imageInput === false && <p className="hint" role="status">전송하면 이 CLI에 첨부 파일의 임시 경로를 전달합니다.</p>}
      <div className="composer-input">
        {/* 끌어 놓기와 붙여넣기도 같은 검사를 거친다. */}
        <input
          ref={picker}
          type="file"
          multiple={!image}
          accept={image ? 'image/png,image/jpeg,image/webp' : undefined}
          hidden
          onChange={(e) => {
            const files = [...(e.target.files ?? [])]
            e.target.value = '' // 같은 파일을 다시 골라도 change가 오게 한다
            void attach(files)
          }}
        />
        <textarea
          ref={box}
          data-draft={view.key}
          aria-label="메시지"
          readOnly={!!remote && sending}
          maxLength={limit}
          placeholder={image ? (files.length ? '이미지에서 바꿀 내용을 적어 주세요' : '만들고 싶은 이미지를 설명해 주세요') : waiting ? '질문에 답하기' : remote && active ? '추가로 부탁할 내용' : cli + '에 메시지 보내기'}
          title="Enter 전송 · Shift+Enter 줄바꿈 · ↑ 지난 글"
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
            if (!text && rowFocusStep(e.nativeEvent) === -1) {
              const last = lastUserText(view.entries)
              if (!last) return
              e.preventDefault()
              setText(last)
              return
            }
            if (e.keyCode === 229 || !shouldSend(e.nativeEvent, view.pending.some((p) => p.kind === 'permission'))) return
            e.preventDefault()
            void submit()
          }}
        />
      </div>
      <div className="composer-row">
        <div className="composer-left">
          <button
            type="button"
            className="button composer-add"
            aria-label={image ? '참고 이미지 첨부' : remote ? '파일 첨부' : guide.attach}
            title={image ? 'PNG, JPG, WebP 한 장 · 최대 ' + IMAGE_LIMIT : remote ? active ? '응답이 끝난 뒤 첨부할 수 있습니다' : '파일 첨부 · 최대 6개' : guide.hint}
            disabled={reading || sending || (!!remote && (active || files.length >= (image ? 1 : 6)))}
            onClick={() => remote && !image ? void attachRemote() : picker.current?.click()}
          >
            <Glyph name={image ? 'photo' : remote ? 'paperclip' : 'plus'} size={14} />
          </button>
          {view.dotDelegation && !view.subagent && (
            <button
              type="button"
              className={'button composer-dot' + (useDot ? ' button-primary' : '')}
              aria-label="Dot 위임" aria-pressed={useDot}
              disabled={sending}
              title="이번 요청에만 외부 ChatGPT Dot 작업 전송과 결과 조회를 허용합니다."
              onClick={() => { setText(useDot ? text.slice(4).trimStart() : '/dot ' + text); box.current?.focus() }}
            >
              <Glyph name="bolt" size={12} />
              <span>Dot<span className="dot-detail"> 위임</span></span>
            </button>
          )}
          {image ? <ImageControls ratio={ratio} change={setRatio} locked={sending || active} /> : remote ? (
            <button type="button" className="button composer-cli" onClick={remote.connect} title="연결 설정 열기">
              <Glyph name="chat" size={13} />
              <span className="composer-cli-text">{cli} · {view.model || '자동'}</span>
            </button>
          ) : (
            <button
              type="button"
              className="button composer-cli"
              aria-haspopup="dialog"
              aria-label={buttonLabel}
              aria-expanded={choosing}
              disabled={active || sending}
              title={active || sending ? fullLabel + ' · 실행이 끝난 뒤에 바꿀 수 있습니다' : fullLabel}
              onClick={() => setChoosing(true)}
            >
              <Glyph name="cpu" size={13} />
              <span className="composer-cli-text">{view.agent === 'deepseek' && cli === 'DeepSeek Harness' ? (
                <><span className="long-name">{cli}</span><span className="short-name">dsh</span>{buttonLabel.slice(cli.length)}</>
              ) : buttonLabel}</span>
              <Glyph name="chevronDown" size={12} />
            </button>
          )}
          {hasEffort && (
            <label className="composer-effort" title={active || sending ? '실행이 끝난 뒤에 바꿀 수 있습니다' : '추론 강도'}>
              <Glyph name="sliders" size={12} />
              <EffortSelect
                id="composer-effort"
                ariaLabel="추론 강도"
                view={view}
                disabled={active || sending}
                onChange={(level) => {
                  setError(null)
                  void window.wwg.setEffort(view.key, level).catch((err) => setError(errorText(err)))
                }}
              />
            </label>
          )}
        </div>
        <div className="composer-right">
          {active && (
            <button type="button" className="button composer-stop" title="중단 (⌘.)" onClick={() => {
              const action = last ? window.wwg.desk({ type: 'cancel', id: last.id }) : window.wwg.interrupt(view.key)
              void action.catch((err) => setError(errorText(err)))
            }}>
              <Glyph name="stop" size={12} />
              <span>중단</span>
              <kbd>⌘.</kbd>
            </button>
          )}
          {image && remote ? (active ? null : !remote.info.connected ? (
            <button type="button" disabled={!remote.link} className="button composer-send" onClick={remote.connect}>
              {remote.link ? '연결 다시 확인' : '확인 중'}
            </button>
          ) : (
            <button type="submit" className="button button-primary composer-send" disabled={reading || sending || !text.trim()}>
              {sending ? '요청 중…' : files.length ? '이미지 수정' : '이미지 생성'}<Glyph name="send" size={13} />
            </button>
          )) : remote && !remote.info.connected ? (
            <button type="button" className="button button-primary composer-send" onClick={remote.connect}>연결하기</button>
          ) : (
            <button type="submit" className="button button-primary composer-send" title={sending ? '전송 중…' : waiting ? '답변 보내기' : '보내기 (Enter)'} disabled={reading || sending || (!text.trim() && !images.length)}>
              <span className={sending ? undefined : 'send-label'}>{sending ? '전송 중…' : waiting ? '답변 보내기' : '보내기'}</span>
              {!sending && <Glyph name="send" size={13} />}
            </button>
          )}
        </div>
      </div>
      {!remote && choosing && <CliPicker {...choices} view={view} onClose={() => {
        setChoosing(false)
        box.current?.focus({ preventScroll: true })
      }} />}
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
export function Chat({ focused, onToggleFocus, tasks, remote, tabs, onDiagnostics, notice, cli, model, picker, view, opening, title, findAt, onCloseFind, list, onToggleList, rail, onToggleRail, onRewind, onFork }: { focused?: boolean; onToggleFocus?: () => void; tasks?: ReactNode; remote?: RemoteActions; tabs?: ReactNode; onDiagnostics?: () => void; notice: ReactNode; cli: string; model: string; picker: PickerProps; view: SessionView; opening: AppState['opening']; title: string; findAt: number; onCloseFind: () => void; list: boolean; onToggleList: () => void; rail: boolean; onToggleRail: () => void; onRewind: (key: string, entryId: string) => void; onFork: (key: string, entryId: string) => void }) {
  const key = view.key
  // 다른 CLI의 새 세션으로 옮긴 뒤에도 강도를 이어서 고를 수 있게 한다.
  const [choosing, setChoosing] = useState(false)
  useEffect(() => { if (remote) setChoosing(false) }, [!!remote])
  const context = contextLabels(view)
  const paused = CLAUDE_PAUSED && view.agent === CLAUDE
  const image = view.agent === IMAGE
  const drop = useImageDrop(key, paused ? undefined : {
    title: image ? '참고 이미지를 여기에 놓으세요' : '이 대화에 파일 첨부',
    hint: image ? 'PNG, JPG, WebP · 한 장 · 최대 ' + IMAGE_LIMIT : remote ? '6개까지 · 이미지 ' + IMAGE_LIMIT + ' · 그 외 8MB' :
      '이미지 5장까지 · 한 장에 최대 ' + IMAGE_LIMIT + ' · 전송 전 미리보기',
    thread: image ? remote?.info.thread : undefined,
    add: item => { void attachToDraft(view, item) },
    error: text => draftError(key, text),
  })
  const can = !paused && view.agent === CLAUDE && view.sessionId !== null
  const rewinds = useMemo(() => (key && can ? { status: (id: string) => opening[forkId(key, id)], files: (id: string) => onRewind(key, id), fork: (id: string) => onFork(key, id) } : undefined), [key, can, opening, onRewind, onFork])
  return (
    <main className="chat" {...drop.events}>
      {drop.overlay}
      <header className="chat-head">
        <button className="icon-button" aria-label="왼쪽 목록" aria-pressed={list} title={`왼쪽 목록 ${list ? '접기' : '펴기'} (⌘B)`} onClick={onToggleList}>
          <Glyph name="sidebarLeft" size={15} />
        </button>
        <div className="chat-title">
          <h1 title={title}>{title}</h1>
          {view.agent === IMAGE ? <p>GPT 이미지 · Codex</p> : remote ? <p>{cli} · {remote.info.connected ? '연결 설정됨' : '연결 꺼짐'}</p> :
            <p title={view.dir + ' · 폴더 경로 복사'}><Copy key={view.dir} text={() => view.dir} label={cli + ' · ' + view.dir} /></p>}
        </div>
        {(context.counts || context.percent) && (
          <span
            className={(view.contextPercent ?? 0) >= 80 ? 'chat-context chat-context-high' : 'chat-context'}
            title={context.title}
            aria-label={'컨텍스트 ' + context.title}
          >
            {context.previous && <span>이전 </span>}<span className="context-caption">컨텍스트 </span>
            {context.counts && <span className={context.percent ? 'context-wide' : ''}>{context.counts} </span>}
            {context.percent}
          </span>
        )}
        <span className={`chat-state chat-state-${view.state}`}>
          <StateDot state={view.state} />
          <span aria-hidden="true">{remote?.info.turns[0] ? STATUSES[remote.info.turns[0].status] : view.compacting ? '압축 중' : STATE_LABEL[view.state]}</span>
          {view.state === 'running' && view.turnStartedAt !== undefined && <Elapsed key={view.turnStartedAt} since={view.turnStartedAt} />}
        </span>
        <span className="chat-copy" title="대화 전체를 Markdown으로 복사합니다(도구 기록은 뺍니다)">
          <Copy text={() => remote ? chatTranscript(remote.info.turns) : toMarkdown(title, view.entries)} label="대화 복사" icon />
        </span>
        {onToggleFocus && (
          <button className="icon-button focus-mode" aria-label="대화 집중 모드" aria-pressed={!!focused}
            title={focused ? '원래 배치로 돌아가기 (⌘⇧L)' : '대화에 집중하기 (⌘⇧L)'} onClick={onToggleFocus}>
            <Glyph name={focused ? 'collapse' : 'expand'} size={15} />
            {focused && <span>집중 모드 종료</span>}
          </button>
        )}
        <button className="icon-button" aria-label="오른쪽 요약" aria-pressed={rail} title={`오른쪽 요약 ${rail ? '접기' : '펴기'} (⌘⇧B)`} onClick={onToggleRail}>
          <Glyph name="sidebarRight" size={15} />
        </button>
      </header>
      {tabs}
      {findAt > 0 && <FindBar key={`find:${view.key}`} at={findAt} onClose={onCloseFind} />}
      <Recover key={`thread:${key}`} title="이 대화를 그리지 못했습니다">
        <Thread remote={remote} cli={cli} model={model} view={view} rewinds={rewinds} />
      </Recover>
      {!remote && view.state === 'error' && <Failure view={view} onDiagnostics={onDiagnostics} />}
      {tasks}
      {paused ? <p className="none paused-banner" role="status">{PAUSED_MESSAGE}</p> : <Composer remote={remote} cli={cli} choices={picker} notice={notice} key={`composer:${view.key}`} view={view} choosing={choosing} setChoosing={setChoosing} />}
    </main>
  )
}
