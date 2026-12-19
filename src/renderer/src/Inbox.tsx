import { useLayoutEffect, useRef, useState } from 'react'
import type { SessionView, StoredDraft } from '../../shared/types'
import { chatAgent, type Job } from '../../shared/desk'
import { FollowupQueue } from './FollowupQueue'
import { Copy } from './Copy'
import { ConfirmButton } from './ConfirmButton'
import { Glyph } from './Mark'
import { RequestCard } from './RequestCard'
import { retryDraftWrites, useDraftIssue, useDrafts, useFailedDraftCount } from './draftShelf'
import { folderName } from './workspace'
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

export function Inbox({ views, questions, restore, select, close }: {
  views: Record<string, SessionView>; select: (v: SessionView)=>void; questions: Job[]; restore: (d: StoredDraft) => Promise<void>; close: () => void
}) {
  const pending = Object.values(views).filter((v) => v.pending.length)
  const count = pending.reduce((n, v) => n + v.pending.length, questions.length)
  const queued = Object.values(views).filter(v => v.outbox?.items.length)
  const drafts = useDrafts()
  const recovered = drafts.filter(d=>d.kind==='queued').reverse()
  const queuedCount = queued.reduce((n,v)=>n+(v.outbox?.items.length ?? 0),recovered.length)
  const records = drafts.filter((d) => d.kind === 'session' || (d.kind === 'chat' && chatAgent(d.agent)))
  const problem = useDraftIssue()
  const failed = useFailedDraftCount()
  const [retrying, setRetrying] = useState(false)
  const [tab, setTab] = useState(count ? 'pending' : queuedCount ? 'queued' : records.length ? 'drafts' : 'pending')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [search, setSearch] = useState('')
  const resume = (d: StoredDraft) => {
    setBusy(true)
    setError('')
    void restore(d).then(close, (e) => { setError(errorText(e)); setBusy(false) })
  }
  const find = (s: string) => s.toLowerCase().normalize('NFC').includes(search.toLowerCase().normalize('NFC').trim())
  const box = useRef<HTMLDialogElement>(null)
  const backdrop = useBackdropClose(!busy)
  useLayoutEffect(() => { box.current?.showModal() }, [])
  return <dialog className="task-desk inbox" ref={box} aria-label="작업함" onClose={close} {...backdrop}>
    <header><h2><Glyph name="inbox" size={16} />작업함</h2><nav>
      <button aria-pressed={tab === 'pending'} onClick={() => setTab('pending')}>확인 대기 · {count}</button>
      <button aria-pressed={tab === 'queued'} onClick={() => setTab('queued')}>전송 대기 · {queuedCount}</button>
      <button aria-pressed={tab === 'drafts'} onClick={() => setTab('drafts')}>세션 초안 · {records.length}</button>
    </nav><button className="icon-button" aria-label="닫기" onClick={close}><Glyph name="close" size={15} /></button></header>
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
        {questions.map((j) => <Reply key={j.id} job={j} />)}
      </> : tab === 'queued' ? <>
        {!queuedCount && <p className="none" role="status">현재 전송을 기다리는 메시지가 없습니다.</p>}
        {error && <p className="desk-error" role="alert">{error}</p>}
        {queued.map(v=><article key={v.key} className="inbox-queue">
          <div className="inbox-location"><small title={v.dir}>{folderName(v.dir)} · {v.agent}</small>
            <button type="button" className="button button-small" onClick={()=>{select(v);close()}}>대화 열기</button></div>
          <h3>{v.title}</h3>
          <FollowupQueue view={v} locked onError={s=>setError(s ?? '')}/>
        </article>)}
        {!!recovered.length && <small>앱을 닫기 전에 대기하던 글입니다. 자동으로 보내지 않습니다. 기존 대화를 확인한 뒤 이어서 쓰세요.</small>}
        {recovered.map(d=><article key={d.id} className="recovered-followup">
          <small title={d.dir}>{folderName(d.dir)} · {d.agent} · {new Date(d.at).toLocaleString('ko-KR')}{d.effort && ' · ' + d.effort}</small>
          <h3>{d.title}</h3>
          <p className="inbox-preview">{d.text}</p>
          {!!d.images && <small>첨부 이미지 {d.images}장을 다시 선택하세요.</small>}
          <div className="desk-line"><Copy text={()=>d.text} label="전체 복사"/>
            <ConfirmButton label="복구한 글 삭제" onConfirm={()=>eraseDraft(d.id)}>삭제</ConfirmButton>
            <button className="button button-primary" disabled={busy} onClick={()=>resume(d)}>이어서 쓰기</button>
          </div>
        </article>)}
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
            <button className="button button-primary" disabled={busy} onClick={()=>resume(d)}>이어서 쓰기</button></div>
        </article>)}
      </>}
    </div>
  </dialog>
}
