import { useSyncExternalStore } from 'react'
import type { PendingRequest, Question, RequestAnswer } from '../../shared/types'
import { clip, errorText, questionEnter, readyAnswers, sendAnswer, toolSummary, visiblePicks } from './chatLogic'
import { formState } from './formState'
import { Glyph } from './Mark'

const DETAIL_LIMIT = 20_000

type QuestionRequest = Extract<PendingRequest, { kind: 'question' }>

type Reply = { picks: Record<string, string[]>; freeText: Record<string, string>; sending: boolean; error: string | null }

// 패널을 바꾸거나 작업함에서 같은 카드를 열어도 작성 중인 답과 전송 잠금을 공유한다.
// 완료된 요청은 세션에서 제거되며, 이후 같은 ID를 재사용해도 이전 내용을 읽을 수 없다.
const replies = new WeakMap<PendingRequest, Map<string, ReturnType<typeof newReply>>>()
function newReply() {
  return formState<Reply>({ picks: {}, freeText: {}, sending: false, error: null })
}

function replyFor(request: PendingRequest, session: string) {
  let bySession = replies.get(request)
  if (!bySession) replies.set(request, bySession = new Map())
  let reply = bySession.get(session)
  if (!reply) bySession.set(session, reply = newReply())
  return reply
}

function QuestionCard({ request, reply, update, answer }: {
  request: QuestionRequest; reply: Reply; update: (change: Partial<Reply>) => void; answer: (a: RequestAnswer) => void
}) {
  const { picks, freeText, sending } = reply
  const chosen = (key: string) => Object.hasOwn(picks, key) ? picks[key] : []
  const typed = (key: string) => Object.hasOwn(freeText, key) ? freeText[key] : ''
  const answers = readyAnswers(request.questions, picks, freeText, sending)
  const toggle = (q: Question, label: string, on: boolean) => {
    const current = chosen(q.question)
    const next = q.multiSelect ? (on ? [...current, label] : current.filter((l) => l !== label)) : [label]
    update({ picks: { ...picks, [q.question]: next } })
  }
  return (
    <form
      onKeyDown={(e) => {
        const action = questionEnter(e.nativeEvent, e.target instanceof HTMLInputElement)
        if (!action) return
        e.preventDefault()
        if (action === 'submit' && answers) e.currentTarget.requestSubmit()
      }}
      onSubmit={(e) => {
        e.preventDefault()
        if (answers) answer({ kind: 'answers', answers })
      }}
    >
      <div className="card-head">
        <span className="card-icon" aria-hidden="true"><Glyph name="help" size={15} /></span>
        <h2>질문</h2>
      </div>
      {request.questions.map((q, i) => (
        <fieldset key={i} disabled={sending}>
          <legend>
            {q.header && <span className="chip">{q.header}</span>}
            {q.question}
          </legend>
          {q.options.map((o) => (
            <label key={o.label} className="option">
              <input
                type={q.multiSelect ? 'checkbox' : 'radio'}
                name={`${request.id}:${i}`}
                disabled={!!typed(q.question).trim()}
                checked={visiblePicks(chosen(q.question), typed(q.question)).includes(o.label)}
                onChange={(e) => toggle(q, o.label, e.target.checked)}
              />
              <span>
                {o.label}
                {o.description && <small>{o.description}</small>}
              </span>
            </label>
          ))}
          <label className="option-free">
            직접 입력
            <input type="text" value={typed(q.question)} onChange={(e) => update({ freeText: { ...freeText, [q.question]: e.target.value } })} />
          </label>
          {!!q.options.length && typed(q.question).trim() && <small className="card-note">입력한 답변을 지우면 선택지를 쓸 수 있습니다.</small>}
        </fieldset>
      ))}
      <div className="card-actions">
        <button type="submit" className="button button-primary" disabled={!answers}>답변 보내기</button>
        <button type="button" className="button" disabled={sending} title="질문에 답하지 않고 에이전트에게 돌려보냅니다" onClick={() => answer({ kind: 'deny' })}>답하지 않기</button>
      </div>
    </form>
  )
}

export function requestCard(id: string, sessionKey: string) {
  const selector = `[data-session-key="${CSS.escape(sessionKey)}"][data-request="${CSS.escape(id)}"]`
  const focused = document.activeElement?.closest<HTMLElement>(selector)
  return focused ?? Array.from(document.querySelectorAll<HTMLElement>(selector)).find(card => card.getClientRects().length)
}

export function focusRequest(id: string, sessionKey: string) {
  const card = requestCard(id, sessionKey)
  card?.scrollIntoView({ block: 'start' })
  card?.focus({ preventScroll: true })
}

export function RequestCard({ sessionKey, request }: { sessionKey: string; request: PendingRequest }) {
  const { read, subscribe, update } = replyFor(request, sessionKey)
  const reply = useSyncExternalStore(subscribe, read, read)
  const { error, sending } = reply
  const answer = (a: RequestAnswer) => {
    if (read().sending) return
    const sent = sendAnswer(sessionKey, request.id, () => window.wwg.answer(sessionKey, request.id, a))
    if (!sent) return
    update({ error: null, sending: true })
    sent.catch((err) => update({ error: errorText(err), sending: false }))
  }
  return (
    <section className="card" data-session-key={sessionKey} data-request={request.id} data-kind={request.kind} tabIndex={-1} aria-label={request.kind === 'question' ? '질문' : '권한 요청'}>
      {request.kind === 'question' ? (
        <QuestionCard reply={reply} update={update} request={request} answer={answer} />
      ) : (
        <>
          <div className="card-head">
            <span className="card-icon" aria-hidden="true"><Glyph name="shield" size={15} /></span>
            <h2>권한 요청: <span className="card-tool">{request.toolName}</span></h2>
          </div>
          <p className="card-summary">{toolSummary(request.toolName, request.input)}</p>
          <pre>{clip(JSON.stringify(request.input, null, 2), DETAIL_LIMIT)}</pre>
          <div className="card-actions">
            <button className="button button-primary" data-answer="approve" disabled={sending} title="⌘Enter" onClick={() => answer({ kind: 'allow' })}>승인<kbd>⌘↵</kbd></button>
            {request.always && request.always.length > 0 && (
              <button className="button" disabled={sending} title={request.always.join('\n')} onClick={() => answer({ kind: 'allowAlways' })}>항상 허용</button>
            )}
            <button className="button" data-answer="deny" disabled={sending} title="⌘Shift+Backspace" onClick={() => answer({ kind: 'deny' })}>거절<kbd>⌘⇧⌫</kbd></button>
          </div>
          {request.always && request.always.length > 0 && (
            <p className="card-note">항상 허용하면 이 폴더에서 다음부터 묻지 않습니다: {request.always.join(', ')}</p>
          )}
        </>
      )}
      {sending && <span className="card-sending" role="status">응답 전송 중…</span>}
      {error && <p className="notice" role="alert">{error}</p>}
    </section>
  )
}
