import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type ComponentProps } from 'react'
import Markdown, { defaultUrlTransform, type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { DSH_INLINE_BYTES, IMAGE_LIMIT } from '../../shared/attachments'
import { FILE_LIMIT, chatAgent, STATUSES, type Job } from '../../shared/desk'
import { remoteMessage, type RemoteActions } from './remoteSessions'
import { chatTranscript } from './deskHelpers'
import { IMAGE, type Ratio } from '../../shared/image-generation'
import { ImageStart, ImageControls, generationRequest, type EditImage } from './ImageChat'
import { ResultFile } from './RemoteChat'
import { Picture, PictureEntry, PictureSession } from './Picture'
import { isLocalLink } from '../../shared/links'
import { FileLink, linkedChildren, linkedText, ReplyFiles, ResultLink, spacedLinks, webAddress } from './MessageLinks'
import { writtenPictures } from './pictureSource'
import { PlanReply, TeamOutput, TeamReply } from './LeadBoard'
import { TeamPreferences, useTeamPreferences } from './TeamPreferences'
import { TurnMeter } from './TurnMeter'
import { ConnectionStatus } from './SessionHealth'
import { FollowupQueue, effortLabel } from './FollowupQueue'
import { contextLabels } from '../../shared/context-window'
import { isPicturePath } from '../../shared/pictures'
import { pasted, useImageDrop, type Dropped } from './imageDrop'
import { attachmentProblem, checkPicture, mediaOf, ReferenceThumb, UploadThumb } from './dropFiles'
import { CLAUDE, type Entry, type SessionView } from '../../shared/types'
import { freshSession, inputGuide, showStart, workOpen, readingRange, requestJump, restoreTop, threadStart, editDraft, draftAfterSend, initialDraft, type Draft, clip, elapsed, errorText, findModel, groupTurns, lastUserText, shouldSend, toMarkdown, toolSummary, workSummary } from './chatLogic'
import { insertSkill, mentionAt, skillMatches, type SkillRef } from '../../shared/skills'
import { causes, causeOf } from '../../shared/diagnostics'
import { Glyph, Mark } from './Mark'
import { templates } from './workspace'
import { discardDraft, getDraft, putDraft, sessionDraft } from './draftShelf'
import { Copy } from './Copy'
import { cliModelLabel } from './cli'
import { CliPicker, type PickerProps } from './CliPicker'
import { EffortSelect } from './EffortSelect'
import { PermissionSelect, permissionLocked, permissionTiming } from './PermissionSelect'
import { Outline, Quoted, SelectionMenu } from './ConversationTools'
import { questionWindow, quoteText, readQuotes, writeQuotes, type QuestionRow } from './conversation'
import { FindBar } from './Find'
import { Recover } from './Recover'
import { focusRequest, RequestCard } from './RequestCard'
import { OpenError, STATE_LABEL, StateDot } from './SessionList'
import { rowFocusStep } from './shortcuts'
import { isBusy, viewActivity } from './sessionActivity'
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

// 사용자 글마다 파일을 복원할 수 있는지와 대화를 갈라낼 수 있는지를 따로 표시한다.
type Rewinds = {
  marks: Map<string, NonNullable<SessionView['checkpoints']>[number]>
  native: boolean
  busy: boolean
  quote: (value: string) => void
  status: (entryId: string) => true | string | undefined; files: (entryId: string) => void; fork: (entryId: string) => void }

function Speaker({ name }: { name: string }) {
  return <div className="speaker"><Mark size={18} /><span>{name}</span></div>
}

const EntryView = memo(function EntryView({ entry, rewinds, tools, speaker }: { speaker?: string; entry: Entry; rewinds?: Rewinds; tools: Set<string> }) {
  switch (entry.kind) {
    case 'user': {
      const status = rewinds?.status(entry.id)
      const point = rewinds?.marks.get(entry.id)
      const unavailable = rewinds?.busy ? '작업이 끝나면 파일을 되돌릴 수 있습니다.' :
        rewinds && !rewinds.native && !point ? '이 질문에는 WWG가 저장한 복원 지점이 없습니다.' :
        point?.reason || (point?.count === 0 ? '기록된 파일 변경이 없습니다.' : '')
      const { quotes, body } = readQuotes(entry.text)
      return (
        <div data-entry={entry.id} className="msg msg-user">
          <div className="msg-user-body">
            <Quoted quotes={quotes} />{linkedText(body)}
            {entry.previews?.length ? <span className="sent-pictures">{entry.previews.map((src, i) =>
              <Picture key={i} src={src} alt={'보낸 이미지 ' + (i + 1)} />)}</span>
              : entry.images ? <span className="msg-images">이미지 {entry.images}장</span> : null}
          </div>
          {(entry.text || rewinds) && (
            <span className="msg-actions">
              {entry.text && <Copy text={() => entry.text} label="내 글 복사" icon />}
              {rewinds && <>
                <button className="quiet" disabled={!!unavailable} title={unavailable || (point?.undo ? '직전에 되돌린 파일을 복구합니다. 다음 질문 전까지 가능합니다.' : point?.team ? '이 팀 작업에서 변경한 파일을 확인하고 되돌립니다.' : '이 글을 보내기 전의 파일 상태로 되돌립니다. 변경 목록을 먼저 확인합니다.')} onClick={() => rewinds.files(entry.id)}>
                  <Glyph name="undo" size={12} />
                  <span>{point?.undo ? '되돌리기 취소' : point?.team ? '팀 변경 되돌리기' : '파일 되돌리기'}{!unavailable && !!point?.count && ' · ' + point.count}</span>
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
      if (entry.picture) return <div data-entry={entry.id}><PictureEntry.Provider value={entry.id}>
        <Picture src={entry.picture} fallbacks={entry.pictureFallbacks} />
      </PictureEntry.Provider></div>
      if (entry.decisionId) return <div data-entry={entry.id} className="answer"><TeamReply id={entry.decisionId} fallback={entry.text} /></div>
      return (
        <div data-entry={entry.id} className="answer">
          {speaker && <Speaker name={speaker} />}
          <PictureEntry.Provider value={entry.id}>
            <PlanReply text={entry.text}><Prose text={entry.text} /></PlanReply>
          </PictureEntry.Provider>
          <span className="msg-actions">
            {rewinds && entry.text && <button className="quiet" title="답변 전체를 인용합니다. 필요한 부분만 드래그해도 됩니다." onClick={() => rewinds.quote(entry.text)}>
              <Glyph name="quote" size={12} />인용</button>}
            <Copy text={() => entry.text} label="답 복사" icon />
          </span>
        </div>
      )
    case 'tool':
      if (entry.decisionId) return <div data-entry={entry.id} className="answer">
        <TeamReply id={entry.decisionId} fallback={entry.isError ? '작업을 배정하지 못했습니다.' : '리드가 작업 분담을 제안했습니다.'} />
      </div>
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

// 하위 에이전트 사이드 패널에 쓰는 간단한 대화 보기. 가상화와 스크롤 복원 없이 최근 기록을 그대로 보여 준다
export function MiniThread({ view, cli }: { view: SessionView; cli: string }) {
  const reading = useRef<Reading>({ expanded: true, work: new Set(), tools: new Set() }).current
  const items = useMemo(() => groupTurns(view.entries), [view.entries])
  const streaming = useDeferredValue(view.streamingText)
  const active = view.state === 'running' || view.state === 'requires_action'
  return (
    <div className="mini-thread">
      <PictureSession.Provider value={view.key}>
        {items.map((item, index) => {
          if (item.kind === 'entry') {
            const previous = items[index - 1]
            const speaker = previous?.kind === 'entry' && previous.entry.kind === 'assistant' ? undefined : cli
            return <EntryView key={item.entry.id} entry={item.entry} speaker={speaker} tools={reading.tools} />
          }
          const live = active && item.current
          return <Work key={`${item.id}:${live}`} entries={item.entries} live={live} reading={reading} />
        })}
        {streaming && (
          <div className="answer">
            {view.entries.at(-1)?.kind !== 'assistant' && <Speaker name={cli} />}
            <Prose text={streaming} streaming />
          </div>
        )}
        {view.state === 'running' && !view.pending.length && !streaming && (
          <p className="thinking" role="status"><i /><i /><i /><span>작업 중</span></p>
        )}
      </PictureSession.Provider>
    </div>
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
  end?: number
}

type Navigate = { current: ((row: QuestionRow) => void) | null }
function Thread({ view, cli, model, rewinds, remote, navigate }: { navigate: Navigate; remote?: RemoteActions; view: SessionView; cli: string; model: string; rewinds?: Rewinds }) {
  const box = useRef<HTMLDivElement>(null)
  const user = useMemo(() => view.entries.findLast((entry) => entry.kind === 'user')?.id, [view.entries])
  const { automatic } = useTeamPreferences()
  const saved = useRef<Reading | null>(null)
  // 이전 자동 이동의 scroll 이벤트보다 다음 작업 카드가 먼저 그려질 수 있다.
  // 사용자가 위로 움직인 경우에만 자동 이동을 해제한다.
  const followed = useRef<number | null>(null)
  const followEnd = (el: HTMLElement) => {
    el.scrollTop = el.scrollHeight
    followed.current = el.scrollTop
  }
  if (!saved.current) saved.current = readings.get(view.key) ?? { user, expanded: false, work: new Set(), tools: new Set() }
  const reading = saved.current
  const [{ first, away }, setRange] = useState(() => readingRange(reading.first, reading.top !== undefined, reading.expanded))
  const [jump, setJump] = useState<ReturnType<typeof requestJump>>(null)
  const hidden = useMemo(() => threadStart(view.entries, first), [view.entries, first])
  const streaming = useDeferredValue(view.streamingText)
  const [end, setEnd] = useState(reading.end)
  const [target, setTarget] = useState<{id: string}>()
  const later = !!end && end < view.entries.length
  const items = useMemo(() => groupTurns(view.entries.slice(hidden, end)), [view.entries, hidden, end])
  useLayoutEffect(() => {
    navigate.current = row => {
      const at = view.entries.findIndex(e => e.id === row.id)
      if (at === -1) return
      const next = questionWindow(view.entries, at)
      reading.expanded = true
      reading.first = next.first
      reading.end = next.end
      reading.top = 0
      reading.anchor = { id: row.id, offset: 24 }
      setRange({ first: next.first, away: true })
      setEnd(next.end)
      setTarget({ id: row.id })
    }
    return () => { navigate.current = null }
  }, [view.entries, navigate, reading])
  const active = view.state === 'running' || view.state === 'requires_action'

  const checkRequests = useCallback(() => {
    if (!view.pending.length && !view.teamId) {
      setJump(null)
      return
    }
    const el = box.current!
    const { top, bottom } = el.getBoundingClientRect()
    const cards = Array.from(el.querySelectorAll<HTMLElement>('[data-request]')).filter(c => c.getClientRects().length).map(card => {
      const action = card.querySelector<HTMLElement>('[data-answer="approve"], button[type="submit"]')
      const { top, bottom } = (action ?? card).getBoundingClientRect()
      return { id: card.dataset.request!, sessionKey: card.dataset.sessionKey, kind: card.dataset.kind as 'question' | 'permission', top, bottom }
    })
    const next = requestJump(cards, top, bottom)
    setJump((old) => old?.label === next?.label && old?.id === next?.id && old?.sessionKey === next?.sessionKey ? old : next)
  }, [view.pending, view.teamId])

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
    if (reading.end || reading.expanded) {
      reading.end = undefined
      reading.first = undefined
      reading.expanded = false
      reading.top = undefined
      reading.anchor = undefined
      setEnd(undefined)
      setRange({ first: undefined, away: false })
      if (box.current) followEnd(box.current)
      return
    }
    const el = box.current!
    followEnd(el)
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
      if (top === undefined) followEnd(el)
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

  useLayoutEffect(() => {
    if (!target) return
    const el = box.current!
    const item = el.querySelector<HTMLElement>('[data-entry="' + CSS.escape(target.id) + '"]')
    if (!item) return
    el.scrollTop += item.getBoundingClientRect().top - el.getBoundingClientRect().top - 24
    remember(el, later || el.scrollHeight - el.scrollTop - el.clientHeight > 48)
    item.classList.add('found-question')
    const timer = setTimeout(() => item.classList.remove('found-question'), 1800)
    return () => { clearTimeout(timer); item.classList.remove('found-question') }
  }, [target])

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
      onClickCapture={(e) => {
        // 완료 카드를 직접 열었을 때 새 내용이 늘어나도 첫 담당자가 위로 사라지지 않게 한다.
        const header = e.target instanceof Element && e.target.closest('.lead-recap[aria-expanded="false"], .lead-inline details:not([open]) > summary')
        if (!header) return
        const el = e.currentTarget
        remember(el,true)
        requestAnimationFrame(() => {
          if (!el.isConnected || !el.contains(header)) return
          const top = el.getBoundingClientRect().top
          el.scrollTop += header.getBoundingClientRect().top - top - 8
          remember(el,later || el.scrollHeight - el.scrollTop - el.clientHeight >= 48)
        })
      }}
      onScroll={(e) => {
        const el = e.currentTarget
        const gap = el.scrollHeight - el.scrollTop - el.clientHeight
        if (!later && reading.top === undefined && followed.current !== null && el.scrollTop >= followed.current - 1 && gap >= 48) {
          followEnd(el)
        } else {
          remember(el, later || gap >= 48)
          if (reading.top === undefined) followed.current = el.scrollTop
        }
        if (view.pending.length || view.teamId) checkRequests()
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
            {!remote && <p className="start-footnote">
              {automatic && !view.subagent && !['plan', 'readOnly'].includes(view.permissionMode ?? '') &&
                <>AI가 필요할 때 팀을 꾸립니다. 참여한 CLI마다 사용량이 발생할 수 있습니다.<br /></>}
              이미지를 대화창에 끌어 놓거나 ⌘V로 붙여넣을 수 있습니다.
            </p>}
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
          {later && <button className="quiet thread-more" onClick={() => {
            remember(box.current!, true)
            const next = Math.min(view.entries.length, end! + 200)
            reading.end = next < view.entries.length ? next : undefined
            setEnd(reading.end)
          }}>이후 대화 더 보기 ({view.entries.length - end!})</button>}
          {!later && streaming && (
            <div className="answer">
              {view.entries.at(-1)?.kind !== 'assistant' && <Speaker name={cli} />}
              <Prose text={streaming} streaming />
            </div>
          )}
        </PictureSession.Provider>
        {/* 보내고 첫 글이 오기 전, 도구가 도는 동안에도 살아 있음을 보인다 */}
        {!later && view.state === 'running' && !streaming && (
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
          {jump ? <button className="button button-wait" onClick={() => focusRequest(jump.id, jump.sessionKey ?? view.key)}>{jump.label}</button>
            : <button className="button" onClick={toBottom}><Glyph name="arrowDown" size={13} />맨 아래로</button>}
        </div>
      )}
    </div>
  )
}

// 전송이 끝날 때 이미 다른 세션을 보고 있거나 입력창이 다시 만들어졌을 수 있다.
// sessionId가 첫 글 이후에 정해지는 CLI가 있다. 화면 키와 저장한 초안의 id를 따로 연결한다.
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
  if (!draft && stored) saveDraft(v.key, { ...initialDraft(undefined, stored.text), nextEffort: stored.effort })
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
  const next = editDraft(draft ?? emptyDraft, item.text)
  if (item.effort !== undefined) next.nextEffort = item.effort
  saveDraft(v.key, next)
  if (bindings.get(v.key)?.id !== id) discardDraft(item)
}
const drafts = new Map<string, Draft>()
const readings = new Map<string, Reading>()
// 메인 탭의 읽던 위치와 작성 중인 초안·임시 첨부를 보존한다. 패널에서 지운 빈 글은 정리를 막지 않는다.
export function hasComposer(key: string) {
  const d = drafts.get(key)
  return readings.has(key) || !!(d && (d.text || d.images.length || d.files?.length || d.reading || d.sending ||
    d.nextEffort !== undefined || d.error))
}

export function releaseWorkerDraft(key: string) {
  if (hasComposer(key)) return
  bindings.delete(key)
  drafts.delete(key)
}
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
  if (meta && !draft.sending) putDraft({ ...meta, kind: chatAgent(meta.agent) ? 'chat' : 'session', text: draft.text, effort: draft.nextEffort })
  listeners.forEach((listener) => listener())
}

// 오른쪽 패널과 메인 탭은 같은 세션 초안·전송 상태를 쓴다.
// 기록만 열어 본 담당자까지 메모리에 계속 붙잡지 않도록 패널의 첫 편집 전에는 새 초안을 만들지 않는다.
export function useComposerDraft(view: SessionView, lazy = false) {
  const key = view.key
  const current = () => drafts.get(key) ?? emptyDraft
  const draft = useSyncExternalStore(subscribe, current, current)
  useLayoutEffect(() => {
    if (!lazy || drafts.has(key) || sessionDraft(view)) bindDraft(view)
  }, [key, view.sessionId, view.agent, view.entries.length > 0, lazy])
  const ensure = () => { if (lazy && !bindings.has(key)) bindDraft(view) }
  const update = (patch: Partial<Draft>) => saveDraft(key, { ...current(), ...patch })
  const setText = (text: string) => {
    ensure()
    saveDraft(key, editDraft(current(), text))
  }
  const restore = (text: string, effort: string | null) => {
    ensure()
    const previous = current()
    saveDraft(key, { ...editDraft(previous, [text, previous.text].filter(Boolean).join('\n\n')), nextEffort: effort })
  }
  const finish = (sent: Draft, success: boolean, error?: string) =>
    saveDraft(key, draftAfterSend(current(), sent, success, error))
  return { draft, current, update, setText, restore, finish }
}

export function useTeamDraft(key: string) {
  const current = () => drafts.get(key) ?? emptyDraft
  const draft = useSyncExternalStore(subscribe, current, current)
  return {
    text: draft.text, locked: !!(draft.reading || draft.sending), attached: !!(draft.images.length || draft.files?.length),
    edit: (text: string) => saveDraft(key, editDraft(current(), text)),
    clear: () => { if (current().text === draft.text) saveDraft(key, editDraft(current(), '')) },
  }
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
  if (!batch.loadFile && !batch.files.length) return
  saveDraft(key, { ...before, reading: true, error: null })
  try {
    const loaded = await batch.loadFile?.()
    if (loaded === null) { saveDraft(key, { ...current(), reading: false }); return }
    const files = loaded ? [loaded] : [...batch.files]
    const count = remote ? before.files?.length ?? 0 : before.images.length
    const target = image ? 'image' : remote ? 'remote' : 'chat'
    const problem = attachmentProblem(files, target, count)
    if (problem) throw new Error(problem)
    const paths: string[] = []
    const images: Draft['images'] = []
    for (const [index, original] of files.entries()) {
      const mediaType = mediaOf(original)
      if (!mediaType.startsWith('image/')) {
        if (!remote) {
          const path = window.wwg.pathForFile(original)
          if (!path) throw new Error('파일 경로를 확인할 수 없습니다. Finder에서 파일을 끌어 놓으세요.')
          paths.push(path)
        }
        continue
      }
      let file: File
      try { file = await checkPicture(original) }
      catch (err) {
        // 브라우저의 임시 파일이 만료되면 같은 드롭의 원본 주소로 한 번 더 시도한다.
        if (!batch.fallback) throw err
        const copy = await batch.fallback()
        if (!copy) { saveDraft(key, { ...current(), reading: false }); return }
        const issue = attachmentProblem([copy], target, count)
        if (issue) throw new Error(issue)
        file = await checkPicture(copy)
      }
      files[index] = file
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

function Composer({ view, displayState, cli, notice, choices, choosing, setChoosing, remote, skills }: { displayState?: SessionView['state']; remote?: RemoteActions; view: SessionView; cli: string; notice: ReactNode; choices: PickerProps; choosing: boolean; setChoosing: (open: boolean) => void; skills: SkillRef[] }) {
  const { automatic, settings } = useTeamPreferences()
  const box = useRef<HTMLTextAreaElement>(null)
  // 찾기 줄이 열려 있다면 이전 초점으로 이 입력창을 기억할 수 있게 먼저 둔다.
  useLayoutEffect(() => {
    if (!document.querySelector('dialog[open]')) box.current?.focus({ preventScroll: true })
  }, [])
  const { draft, current, update, setText, restore, finish } = useComposerDraft(view)
  const { text, images, files = [], sending, reading, error, nextEffort } = draft
  const { quotes, body } = useMemo(() => view.agent === IMAGE ? { quotes: [], body: text } : readQuotes(text), [text, view.agent])
  const image = view.agent === IMAGE
  const [ratio, setRatio] = useState<Ratio>('auto')
  const guide = inputGuide(view.imageInput)
  const setError = (error: string | null) => update({ error })
  const picker = useRef<HTMLInputElement>(null)
  const active = view.state === 'running' || view.state === 'requires_action'
  const execution = viewActivity(view)
  const groupBusy = isBusy(displayState ?? execution)
  const pickerBusy = groupBusy || !!view.teamId || !!view.outbox || sending
  const hasEffort = !remote && view.effortChoices.length > 0
  const managedChild = !!view.teamId && !!view.subagent
  const canQueue = !remote && !managedChild && (view.agent !== CLAUDE || (automatic && !view.subagent) || !!view.teamId || !!view.outbox)
  const pending = view.outbox?.items.findLast(item => !item.issue)
  // 지난 협업의 담당자를 따로 재개하면 상위 행에는 활동을 표시하지만 CLI는 새 요청을 바로 받는다.
  const queuing = canQueue && (isBusy(execution) || !!view.teamId || !!view.outbox?.paused || !!pending)
  const independent = !remote && groupBusy && !isBusy(execution) && !queuing
  const targetEffort = nextEffort !== undefined ? nextEffort : pending ? pending.effort : view.effort
  const effortMissing = canQueue && nextEffort != null && !view.effortChoices.some(c=>c.value===nextEffort)
  const effortForNext = hasEffort && canQueue && (queuing || !!view.outbox || nextEffort !== undefined)
  const fullLabel = cliModelLabel(cli, view.model, choices.models, view)
  const buttonLabel = hasEffort ? cliModelLabel(cli, view.model, choices.models) : fullLabel
  // 계획 모드와 패스트 모드. 모델·CLI가 지원할 때만 입력창에 토글로 보인다
  const plan = view.permissionMode === 'plan'
  const modeTiming = !remote && !image && permissionTiming(view)
  const canPlan = !remote && !image && (view.agent === CLAUDE || view.planMode === true)
  const canFast = !remote && !image && view.agent === CLAUDE && findModel(choices.models, view.model)?.supportsFastMode === true
  const togglePlan = () => {
    setError(null)
    void window.wwg.setPermissionMode(view.key, plan ? 'default' : 'plan').catch((err) => setError(errorText(err)))
  }
  const toggleFast = () => {
    setError(null)
    void window.wwg.setFastMode(view.key, !view.fastMode).catch((err) => setError(errorText(err)))
  }
  // '$' 멘션 자동완성. 커서 앞의 '$'와 이름 조각으로 설치된 스킬을 찾는다
  const [mention, setMention] = useState<{ start: number; query: string; index: number } | null>(null)
  const mentionSkills = remote || image ? [] : skills
  const mentionList = useMemo(() => (mention ? skillMatches(mentionSkills, mention.query).slice(0, 8) : []), [mention, mentionSkills])
  const syncMention = (value: string, caret: number) => {
    const at = mentionSkills.length ? mentionAt(value, caret) : null
    setMention(at ? { ...at, index: 0 } : null)
  }
  const chooseMention = (name: string) => {
    const el = box.current
    const caret = el?.selectionStart ?? body.length
    const next = insertSkill(body, caret, name)
    setText(writeQuotes(quotes, next.text))
    setMention(null)
    requestAnimationFrame(() => {
      el?.focus({ preventScroll: true })
      el?.setSelectionRange(next.caret, next.caret)
    })
  }

  const last = remote?.info.turns[0]
  const waiting = last?.status === 'waiting'
  const sendLabel = sending ? '전송 중…' : queuing ? '대기열에 추가' : independent ? '상위 대화에 바로 보내기' : waiting ? '답변 보내기' : '보내기'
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
    if (managedChild) return
    if (effortMissing) return setError('추론 강도를 확인하거나 현재 설정을 선택한 뒤 보내세요.')
    if (!body.trim() && quotes.length && !draft.images.length) return setError('인용한 내용에 질문을 덧붙여 주세요.')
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
        finish(draft, true)
        remote.sent(result)
        return
      }
      for (const img of draft.images) await prepareImage(img.upload, tokens)
      const sent = await window.wwg.send(view.key, draft.text, tokens.length ? { tokens } : undefined,
        effortForNext ? targetEffort : undefined, automatic && !view.subagent ? settings : undefined)
      finish(draft, sent)
    } catch (err) {
      if (tokens.length) void window.wwg.discardImages(tokens).catch(() => {})
      finish(draft, false, errorText(err))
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
      {view.teamId && !view.subagent && !active
        ? <TeamOutput id={view.teamId} queued={view.outbox?.items.filter(i => !i.issue).length ?? 0} />
        : (!remote || (image && view.turnUsage)) && view.turnId && <TurnMeter key={view.turnId} id={view.turnId} view={view} />}
      {modeTiming && <p className="hint" role="status">{modeTiming}</p>}
      {canQueue && <FollowupQueue view={view} displayState={displayState} locked={!!(text || images.length || reading || sending)} onError={setError}
        onEdit={(value, level) => {
          restore(value, level)
          box.current?.focus()
        }} />}
      {effortMissing && <div className="followup-retry" role="status">선택한 추론 강도({nextEffort})를 현재 모델에서 확인할 수 없습니다.
        <button type="button" className="button button-small" onClick={()=>update({nextEffort:undefined,error:null})}>현재 설정 사용</button>
      </div>}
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
      {view.agent === 'deepseek' && view.imageInput !== false && images.some(img => img.size > DSH_INLINE_BYTES) &&
        <p className="hint" role="status">DeepSeek에는 2MB를 넘는 이미지의 첫 프레임을 압축해 보냅니다. 원본은 유지됩니다.</p>}
      <Quoted quotes={quotes} remove={sending ? undefined : i => setText(writeQuotes(quotes.filter((_, j) => j !== i), body))} />
      {mention && mentionList.length > 0 && (
        <ul className="skill-mentions" role="listbox" aria-label="스킬 멘션">
          <li className="skill-mentions-head" role="presentation">
            <span>스킬 멘션</span>
            <small>↑↓ 이동 · Enter 선택 · Esc 닫기</small>
          </li>
          {mentionList.map((skill, i) => (
            <li key={skill.name} role="option" aria-selected={i === mention.index}>
              <button
                type="button"
                tabIndex={-1}
                onMouseDown={(e) => { e.preventDefault(); chooseMention(skill.name) }}
                onMouseEnter={() => setMention((m) => (m ? { ...m, index: i } : m))}
              >
                <strong>${skill.name}</strong>
                <small title={skill.summary}>{skill.summary}</small>
                <span>{skill.kind === 'plugin' ? '플러그인' : skill.kind === 'command' ? '명령' : '스킬'}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="composer-input">
        {/* 끌어 놓기와 붙여넣기도 같은 검사를 거친다. */}
        <input
          ref={picker}
          type="file"
          multiple={!image}
          accept={image ? 'image/png,image/jpeg,image/webp,image/avif,image/tiff' : undefined}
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
          readOnly={managedChild || (!!remote && sending)}
          maxLength={limit === undefined ? undefined : Math.max(0, limit - text.length + body.length)}
          placeholder={managedChild ? '리드가 이 작업을 진행하고 있습니다.' : view.teamId ? '다음 요청을 입력하세요. 팀 작업을 마친 뒤 보냅니다.' : queuing ? '다음 질문을 입력하세요. Enter로 대기열에 추가합니다.' : independent ? '이전 담당자의 작업 중에도 상위 대화에 바로 보냅니다.' : image ? (files.length ? '이미지에서 바꿀 내용을 적어 주세요' : '만들고 싶은 이미지를 설명해 주세요') : waiting ? '질문에 답하기' : remote && active ? '추가로 부탁할 내용' : cli + '에 메시지 보내기'}
          title="Enter 전송 · Shift+Enter 줄바꿈 · ↑ 지난 글"
          rows={1}
          value={body}
          onChange={(e) => {
            const value = e.target.value
            setText(writeQuotes(quotes, value))
            syncMention(value, e.target.selectionStart ?? value.length)
          }}
          onPaste={(e) => {
            try {
              const batch = pasted(e.clipboardData)
              if (!batch) return
              e.preventDefault()
              void attachToDraft(view, batch)
            } catch (err) { e.preventDefault(); setError(errorText(err)) }
          }}
          onBlur={() => setMention(null)}
          onKeyDown={(e) => {
            // '$' 스킬 멘션 목록이 열려 있으면 방향키·Enter·Tab·Esc를 목록에 쓴다
            if (!e.nativeEvent.isComposing && mention && mentionList.length) {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                setMention((m) => (m ? { ...m, index: (m.index + (e.key === 'ArrowDown' ? 1 : -1) + mentionList.length) % mentionList.length } : m))
                return
              }
              if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault()
                chooseMention(mentionList[mention.index].name)
                return
              }
              if (e.key === 'Escape') {
                e.preventDefault()
                setMention(null)
                return
              }
            }
            // 빈 칸에서 ↑를 누르면 마지막으로 보낸 글을 다시 불러와 고쳐 보낼 수 있다
            if (!text && rowFocusStep(e.nativeEvent) === -1) {
              const last = lastUserText(view.entries)
              if (!last) return
              e.preventDefault()
              setText(last)
              return
            }
            const approval = view.pending.some(p => p.kind === 'permission') || (!remote && !view.pending.length && displayState === 'requires_action')
            if (e.keyCode === 229 || !shouldSend(e.nativeEvent, approval)) return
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
              disabled={pickerBusy}
              title={pickerBusy ? fullLabel + ' · 실행이 끝난 뒤에 바꿀 수 있습니다' : fullLabel}
              onClick={() => setChoosing(true)}
            >
              <Glyph name="cpu" size={13} />
              <span className="composer-cli-text">{view.agent === 'deepseek' && cli === 'DeepSeek Harness' ? (
                <><span className="long-name">{cli}</span><span className="short-name">dsh</span>{buttonLabel.slice(cli.length)}</>
              ) : buttonLabel}</span>
              <Glyph name="chevronDown" size={12} />
            </button>
          )}
          {!remote && !image && <PermissionSelect inline view={view} models={choices.models} disabled={sending || reading} onError={setError} />}
          {canPlan && (
            <button
              type="button"
              className={'button composer-toggle' + (plan ? ' is-on' : '')}
              aria-pressed={plan}
              disabled={sending || reading || permissionLocked(view)}
              title={plan ? '계획 모드 끄기 (파일을 수정하지 않고 계획만 세웁니다)' : '계획 모드: 파일을 수정하지 않고 계획만 세웁니다'}
              onClick={togglePlan}
            >
              <Glyph name="target" size={12} />
              <span>계획</span>
            </button>
          )}
          {canFast && (
            <button
              type="button"
              className={'button composer-toggle' + (view.fastMode ? ' is-on' : '')}
              aria-pressed={!!view.fastMode}
              disabled={sending || reading || !!view.teamId}
              title={view.fastMode ? '패스트 모드 끄기' : '패스트 모드: 같은 모델에서 더 빠르게 응답합니다. 사용량이 더 들 수 있습니다'}
              onClick={toggleFast}
            >
              <Glyph name="bolt" size={12} />
              <span>빠름</span>
            </button>
          )}
          {hasEffort && (
            <label className={'composer-effort' + (effortForNext ? ' is-next' : '')}
              title={effortForNext ? '현재 강도는 ' + effortLabel(view, view.effort) + '입니다. 선택한 값은 다음 메시지부터 적용됩니다.' : '추론 강도'}>
              <Glyph name="sliders" size={12} />
              <EffortSelect
                id="composer-effort"
                ariaLabel={effortForNext ? '다음 메시지 추론 강도' : '추론 강도'}
                view={{ effort: targetEffort, effortChoices: view.effortChoices }}
                disabled={(groupBusy && !canQueue) || managedChild || sending}
                onChange={(level) => {
                  if (effortForNext) { update({ nextEffort: level, error: null }); return }
                  setError(null)
                  void window.wwg.setEffort(view.key, level).catch((err) => setError(errorText(err)))
                }}
              />
            </label>
          )}
        </div>
        <div className="composer-right">
          {(active || !!view.teamId) && (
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
            <button type="submit" className="button button-primary composer-send" title={sending ? sendLabel : sendLabel + ' (Enter)'} aria-label={sendLabel} disabled={managedChild || reading || sending || (!body.trim() && !images.length)}>
              <span className="send-label">{sending ? sendLabel : queuing ? '대기 추가' : independent ? '바로 보내기' : sendLabel}</span>
              <Glyph name={sending ? 'clock' : 'send'} size={13} />
            </button>
          )}
        </div>
      </div>
      {!remote && choosing && <CliPicker {...choices} view={view} busy={pickerBusy} onClose={() => {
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
export function Chat({ displayState, focused, onToggleFocus, tasks, remote, tabs, onDiagnostics, notice, cli, model, picker, view, opening, title, findAt, onCloseFind, list, onToggleList, rail, onToggleRail, onRewind, onFork, onOrigin, skills = [] }: { displayState?: SessionView['state']; onOrigin?: () => void; focused?: boolean; onToggleFocus?: () => void; tasks?: ReactNode; remote?: RemoteActions; tabs?: ReactNode; onDiagnostics?: () => void; notice: ReactNode; cli: string; model: string; picker: PickerProps; view: SessionView; opening: AppState['opening']; title: string; findAt: number; onCloseFind: () => void; list: boolean; onToggleList: () => void; rail: boolean; onToggleRail: () => void; onRewind: (key: string, entryId: string) => void; onFork: (key: string, entryId: string, quote?: string) => void; skills?: SkillRef[] }) {
  const key = view.key
  // 다른 CLI의 새 세션으로 옮긴 뒤에도 강도를 이어서 고를 수 있게 한다.
  const [choosing, setChoosing] = useState(false)
  useEffect(() => { if (remote) setChoosing(false) }, [!!remote])
  const navigate = useRef<Navigate['current']>(null)
  const context = contextLabels(view)
  const image = view.agent === IMAGE
  const drop = useImageDrop(key, {
    title: image ? '참고 이미지를 여기에 놓으세요' : '이 대화에 파일 첨부',
    hint: image ? 'PNG, JPG, WebP, AVIF, TIFF · 한 장 · 최대 ' + IMAGE_LIMIT : remote ? '6개까지 · 이미지 ' + IMAGE_LIMIT + ' · 그 외 8MB' :
      '이미지 5장까지 · 한 장에 최대 ' + IMAGE_LIMIT + ' · 전송 전 미리보기',
    thread: image ? remote?.info.thread : undefined,
    add: item => { void attachToDraft(view, item) },
    error: text => draftError(key, text),
  })
  const can = !remote && (view.agent !== CLAUDE || view.sessionId !== null)
  const addQuote = useCallback((value: string) => {
    try {
      const current = drafts.get(key) ?? emptyDraft
      if (current.sending) throw new Error('메시지 전송을 마친 뒤 인용하세요.')
      saveDraft(key, { ...editDraft(current, quoteText(current.text, value)), error: null })
      document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus({ preventScroll: true })
    } catch (err) { draftError(key, errorText(err)) }
  }, [key])
  const busy = !!view.teamId || !!view.outbox || isBusy(displayState ?? viewActivity(view))
  const rewinds = useMemo(() => (key && can ? {
    status: (id: string) => opening[forkId(key, id)], busy, quote: addQuote,
    native: view.agent === CLAUDE, marks: new Map(view.checkpoints?.map(p => [p.id, p])),
    files: (id: string) => onRewind(key, id), fork: (id: string) => onFork(key, id),
  } : undefined), [key, can, opening, onRewind, onFork, addQuote, busy, view.agent, view.checkpoints])
  return (
    <TeamPreferences><main className="chat" {...drop.events}>
      {drop.overlay}
      {!image && <SelectionMenu key={key} quote={addQuote} aside={can && view.agent !== CLAUDE ? (id, text) => {
        try { onFork(key, id, quoteText('', text)) } catch (err) { draftError(key, errorText(err)) }
      } : undefined} />}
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
        {!remote && !image && view.health ? <ConnectionStatus key={view.key} displayState={displayState} view={view} cli={cli} onDiagnostics={onDiagnostics} /> :
        <span className={`chat-state chat-state-${displayState ?? view.state}`}>
          <StateDot state={displayState ?? view.state} />
          <span aria-hidden="true">{remote?.info.turns[0] ? STATUSES[remote.info.turns[0].status] : view.compacting ? '압축 중' : STATE_LABEL[displayState ?? view.state]}</span>
          {view.state === 'running' && view.turnStartedAt !== undefined && <Elapsed key={view.turnStartedAt} since={view.turnStartedAt} />}
        </span>}
        <Outline key={'outline:' + key} entries={view.entries} choose={row => navigate.current?.(row)} />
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
      {view.origin && <div className="chat-origin">
        <button className="quiet" onClick={onOrigin} title={view.origin.title}>← 원래 대화</button>
        <span>{view.origin.kind === 'aside' ? '곁대화 · 선택한 인용만 담았습니다' :
          '갈래 · 앞선 질문 ' + view.origin.questions + '개' + (view.origin.clipped ? ' · 최근 대화만 가져옴' : '') +
          (view.origin.attachments ? ' · 첨부 ' + view.origin.attachments + '개는 다시 선택해 주세요' : ' · 파일은 현재 상태입니다')}</span>
      </div>}
      {findAt > 0 && <FindBar key={`find:${view.key}`} at={findAt} onClose={onCloseFind} />}
      <Recover key={`thread:${key}`} title="이 대화를 그리지 못했습니다">
        <Thread navigate={navigate} remote={remote} cli={cli} model={model} view={view} rewinds={rewinds} />
      </Recover>
      {!remote && view.state === 'error' && <Failure view={view} onDiagnostics={onDiagnostics} />}
      {tasks}
      <Composer displayState={displayState} remote={remote} cli={cli} choices={picker} notice={notice} key={`composer:${view.key}`} view={view} choosing={choosing} setChoosing={setChoosing} skills={skills} />
    </main></TeamPreferences>
  )
}
