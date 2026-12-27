import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AgentChoice, SessionView, StoredDraft } from '../../shared/types'
import { chatAgent, type Job } from '../../shared/desk'
import { FollowupQueue } from './FollowupQueue'
import { Copy } from './Copy'
import { ConfirmButton } from './ConfirmButton'
import { Glyph } from './Mark'
import { RequestCard } from './RequestCard'
import { retryDraftWrites, useDraftIssue, useDrafts, useFailedDraftCount } from './draftShelf'
import { agentName, folderName, matchesSession, searchTerms } from './workspace'
import { rowId, type Found } from './store'
import { STATE_LABEL, StateDot } from './SessionList'
import type { SessionActivity } from './sessionActivity'
import { errorText } from './chatLogic'
import { eraseDraft } from './Chat'
import { useBackdropClose } from './useBackdropClose'

function Reply({ job }: { job: Job }) {
  const [answer, set] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, error] = useState('')
  const submit = async () => {
    setBusy(true)
    try { await window.wwg.desk({ type: 'answer', id: job.id, text: answer }) }
    catch (e) { error(errorText(e)); setBusy(false) }
  }
  return <article>
    <h3>ChatGPT 앱 · {job.prompt.slice(0, 60)}</h3>
    <p>{job.updates.findLast((u) => u.kind === 'question')?.text}</p>
    <textarea aria-label="질문에 답하기" value={answer} onChange={(e) => set(e.target.value)} maxLength={4000} />
    <div className="desk-line">{err && <small role="alert">{err}</small>}
      <button className="button button-primary" disabled={busy || !answer.trim()} onClick={submit}>답변 보내기</button></div>
  </article>
}

type Current = () => boolean
const HISTORY_PAGE = 30
const historyTime = new Intl.DateTimeFormat('ko-KR', { dateStyle:'medium', timeStyle:'medium', hourCycle:'h23' })

function historyStatus(row: Found['row'], view?: SessionView) {
  if (row.badge) return row.badge
  if (row.state !== 'idle') return STATE_LABEL[row.state]
  if (!view) return '기록'
  if (view.outbox?.paused) return '전송 보류'
  if (view.outbox?.items.some(item => item.issue)) return '미전송'
  if (row.unread) return '새 결과'
  return view.workerEndedAt != null ? '종료' : '대기'
}

export function Inbox({ views, questions, restore, select, close, history, showHistory, openHistory, manage, activity, agents, showWaiting }: {
  activity?: SessionActivity
  showWaiting?: (key: string) => void
  agents?: AgentChoice[]
  history?: Found[]; showHistory?: boolean; openHistory?: (item: Found, current: Current) => Promise<void>
  manage?: (sessionId: string, title: string) => void
  views: Record<string, SessionView>; select: (v: SessionView)=>void; questions: Job[]; restore: (d: StoredDraft, current: Current) => Promise<void>; close: () => void
}) {
  const pending = Object.values(views).filter((v) => v.pending.length)
  const unopened = showWaiting && activity ? [...activity.unopenedRequests.values()] : []
  const count = pending.reduce((n, v) => n + v.pending.length, questions.length + unopened.length)
  const queued = Object.values(views).filter(v => v.outbox?.items.length)
  const drafts = useDrafts()
  const recovered = drafts.filter(d=>d.kind==='queued').reverse()
  const queuedCount = queued.reduce((n,v)=>n+(v.outbox?.items.length ?? 0),recovered.length)
  const records = drafts.filter((d) => d.kind === 'session' || (d.kind === 'chat' && chatAgent(d.agent)))
  const problem = useDraftIssue()
  const failed = useFailedDraftCount()
  const [retrying, setRetrying] = useState(false)
  const [limit, setLimit] = useState(HISTORY_PAGE)
  const [tab, selectTab] = useState(showHistory ? 'history' : count ? 'pending' : queuedCount ? 'queued' : records.length ? 'drafts' : 'pending')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [search, setSearch] = useState('')
  const [opening, setOpening] = useState<string>()
  const [filter, setFilter] = useState('')
  const matches = useMemo(() => {
    if (!history || tab !== 'history') return []
    const terms = searchTerms(filter)
    return terms.length ? history.filter(item => matchesSession(item, terms, agents)) : history
  }, [agents, filter, history, tab])
  const box = useRef<HTMLDialogElement>(null)
  // 다른 탭으로 옮기거나 작업함을 닫은 뒤에 도착한 열기 응답은 화면을 전환하지 않는다.
  const request = useRef<symbol | null>(null)
  const setTab = (next: string) => {
    if (tab === next) return
    request.current = null
    setOpening(undefined)
    setBusy(false)
    setError('')
    selectTab(next)
    box.current?.querySelector('.desk-pane')?.scrollTo({ top:0 })
  }
  const open = (work: (current: Current) => Promise<void>, row?: string) => {
    if (request.current) return
    const id = Symbol()
    request.current = id
    const current = () => request.current === id && !!box.current?.open
    setOpening(row)
    setBusy(true)
    setError('')
    void work(current).then(() => {
      if (current()) close()
    }, e => {
      if (!current()) return
      request.current = null
      setError(errorText(e))
      setBusy(false)
    })
  }
  const find = (s: string) => s.toLowerCase().normalize('NFC').includes(search.toLowerCase().normalize('NFC').trim())
  const backdrop = useBackdropClose(!busy)
  useLayoutEffect(() => {
    box.current?.showModal()
    box.current?.querySelector<HTMLElement>('nav [aria-pressed=true]')?.focus()
  }, [])
  const dismiss = () => {
    close()
    // 마지막 하위 기록을 일반 대화로 복구하면 작업 공간의 열기 단추가 사라진다.
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body || document.querySelector('dialog[open]')) return
      const trigger = document.querySelector<HTMLElement>('.list .desk-open')
      if (trigger?.getClientRects().length) trigger.focus()
      else document.querySelector<HTMLElement>('.composer textarea')?.focus()
    })
  }
  const priorLimit = useRef(limit)
  useLayoutEffect(() => {
    // 더 보기 단추 앞에 항목을 추가하므로 키보드 사용자가 새 기록을 건너뛰지 않게 한다.
    const index = priorLimit.current
    priorLimit.current = limit
    if (limit <= index) return
    const first = box.current?.querySelectorAll<HTMLButtonElement>('.child-history li > button:first-child')[index]
    first?.scrollIntoView({ block:'nearest' })
    first?.focus({ preventScroll:true })
  }, [limit])
  return <dialog className="task-desk inbox" ref={box} aria-label="작업함" onClose={dismiss} {...backdrop}>
    <header><h2><Glyph name="inbox" size={16} />작업함</h2><nav>
      <button aria-pressed={tab === 'pending'} onClick={() => setTab('pending')}>확인 대기 · {count}</button>
      <button aria-pressed={tab === 'queued'} onClick={() => setTab('queued')}>전송 대기 · {queuedCount}</button>
      <button aria-pressed={tab === 'drafts'} onClick={() => setTab('drafts')}>세션 초안 · {records.length}</button>
      {history && <button aria-pressed={tab === 'history'} onClick={() => setTab('history')}>하위 기록 · {history.length}</button>}
    </nav><button className="icon-button" aria-label="닫기" onClick={() => box.current?.close()}><Glyph name="close" size={15} /></button></header>
    <div className="desk-pane">
      {problem && <div className="desk-error desk-line" role="alert">
        <span>{problem}</span>
        {!!failed && <button className="button" disabled={retrying} onClick={() => {
          setRetrying(true)
          void retryDraftWrites().finally(() => setRetrying(false))
        }}>{retrying ? '저장 중…' : '저장 다시 시도'}</button>}
      </div>}
      {tab === 'pending' ? <>
        {!count && <p className="none" role="status">지금은 확인할 요청이 없습니다.</p>}
        {pending.map((v) => <article key={v.key}>
          <div className="inbox-location"><small title={v.dir}>{folderName(v.dir)} · {v.agent}{v.subagent ? ' · 하위 에이전트' : ''}</small>
            <button type="button" className="button button-small" onClick={()=>{select(v); close()}}>대화 열기</button></div>
          <h3>{v.title}</h3>
          {v.pending.map((r) => <RequestCard key={r.id} sessionKey={v.key} request={r} />)}
        </article>)}
        {unopened.map(({ parent, run }) => <article key={run.key}>
          <div className="inbox-location"><small title={views[parent].dir}>{folderName(views[parent].dir)} · {run.agent} · 하위 에이전트</small>
            <button type="button" className="button button-small" onClick={() => { showWaiting?.(run.key); close() }}>요청 보기</button></div>
          <h3>{run.title || '하위 에이전트'}</h3>
        </article>)}
        {questions.map((j) => <Reply key={j.id} job={j} />)}
      </> : tab === 'queued' ? <>
        {!queuedCount && <p className="none" role="status">현재 전송을 기다리는 메시지가 없습니다.</p>}
        {error && <p className="desk-error" role="alert">{error}</p>}
        {queued.map(v=><article key={v.key} className="inbox-queue">
          <div className="inbox-location"><small title={v.dir}>{folderName(v.dir)} · {v.agent}</small>
            <button type="button" className="button button-small" onClick={()=>{select(v);close()}}>대화 열기</button></div>
          <h3>{v.title}</h3>
          <FollowupQueue view={v} displayState={activity?.state(v)} locked onError={s=>setError(s ?? '')}/>
        </article>)}
        {!!recovered.length && <small>앱을 닫기 전에 대기하던 글입니다. 자동으로 보내지 않습니다. 기존 대화를 확인한 뒤 이어서 쓰세요.</small>}
        {recovered.map(d=><article key={d.id} className="recovered-followup">
          <small title={d.dir}>{folderName(d.dir)} · {d.agent} · {new Date(d.at).toLocaleString('ko-KR')}{d.effort && ' · ' + d.effort}</small>
          <h3>{d.title}</h3>
          <p className="inbox-preview">{d.text}</p>
          {!!d.images && <small>첨부 이미지 {d.images}장을 다시 선택하세요.</small>}
          <div className="desk-line"><Copy text={()=>d.text} label="전체 복사"/>
            <ConfirmButton label="복구한 글 삭제" onConfirm={()=>eraseDraft(d.id)}>삭제</ConfirmButton>
            <button className="button button-primary" disabled={busy} onClick={() => open(current => restore(d, current))}>이어서 쓰기</button>
          </div>
        </article>)}
      </> : tab === 'history' && history ? <>
        {(history.length > HISTORY_PAGE || filter) && <input type="search" aria-label="하위 기록 필터"
          placeholder="제목, 프로젝트 또는 CLI로 좁히기" value={filter} disabled={busy}
          onChange={e => { setFilter(e.target.value); setLimit(HISTORY_PAGE); setError(''); setOpening(undefined) }}/>}
        <small role="status">{busy ? '하위 기록을 여는 중…' : filter.trim() ? (matches.length ? '일치하는 하위 기록 ' + matches.length + '개' : '일치하는 하위 기록이 없습니다.')
          : '실행 중인 하위 에이전트는 부모 대화의 오른쪽 요약에서도 열 수 있습니다.'}</small>
        {!history.length && <p className="none" role="status">등록한 프로젝트에 하위 세션 기록이 없습니다.</p>}
        <ul className="child-history" aria-label="하위 세션 기록" aria-busy={busy}>
          {matches.slice(0, limit).map((item, index) => {
            const { dir, row } = item
            const id = row.sessionId
            const key = rowId(dir, row)
            const here = opening === key
            const time = row.lastModified != null ? new Date(row.lastModified) : null
            const modified = time && Number.isFinite(time.getTime()) ? time : null
            return <li key={key} aria-posinset={index+1} aria-setsize={matches.length}>
              <button type="button" title={row.title || '하위 에이전트'} disabled={!openHistory || (busy && !here)}
                aria-disabled={busy && here || undefined} onClick={() => openHistory && open(current => openHistory(item, current), key)}>
                <span aria-hidden="true"><StateDot state={row.state}/></span>
                <span><strong>{row.title || '하위 에이전트'}</strong>
                  <small title={dir + ' · ' + row.agent}>
                    <span>{folderName(dir)} · {agentName(row.agent, agents ?? [])}{row.worktree && ' · ' + row.worktree}</span>
                    {modified && <time dateTime={modified.toISOString()}> · {historyTime.format(modified)}</time>}
                  </small>
                </span>
                <small>{busy && here ? '여는 중…' : historyStatus(row, row.key ? views[row.key] : undefined)}</small>
              </button>
              {id && manage && <button type="button" className="icon-button" aria-haspopup="dialog" aria-label={(row.title || '하위 에이전트') + ' 관리'}
                disabled={busy} onClick={() => manage(id, row.title)}><Glyph name="more" size={14}/></button>}
              {here && error && <p className="desk-error" role="alert">{error}</p>}
            </li>
          })}
        </ul>
        {matches.length > limit && <button className="quiet" disabled={busy} onClick={() => setLimit(n => n + HISTORY_PAGE)}>더 보기 · {matches.length - limit}개 남음</button>}
      </> : <>
        <input type="search" aria-label="초안 검색" placeholder="프로젝트, CLI 또는 초안 내용 검색" value={search} onChange={(e) => setSearch(e.target.value)} />
        <small>이어서 쓰기를 눌러도 자동 전송되지 않습니다. 첨부는 다시 선택하세요.</small>
        {error && <p className="desk-error" role="alert">{error}</p>}
        {!records.length && <p className="none">보관 중인 세션 초안이 없습니다.</p>}
        {records.filter((d) => find([d.title, d.dir, d.text, d.agent].join(' '))).map((d) => <article key={d.id}>
          <small title={d.dir}>{folderName(d.dir)} · {d.agent} · {new Date(d.at).toLocaleString('ko-KR')}</small>
          <h3>{d.title}</h3><p className="inbox-preview">{d.text}</p>
          <div className="desk-line"><Copy text={() => d.text} label="전체 복사" />
            <ConfirmButton label="이 초안 지우기" onConfirm={() => eraseDraft(d.id)}>삭제</ConfirmButton>
            <button className="button button-primary" disabled={busy} onClick={() => open(current => restore(d, current))}>이어서 쓰기</button></div>
        </article>)}
      </>}
    </div>
  </dialog>
}
