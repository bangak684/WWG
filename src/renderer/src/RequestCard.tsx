import { useState } from 'react'
import type { PendingRequest, Question, RequestAnswer } from '../../shared/types'
import { clip, errorText, questionEnter, readyAnswers, sendAnswer, toolSummary, visiblePicks } from './chatLogic'
import { Glyph } from './Mark'

const DETAIL_LIMIT = 20_000

type QuestionRequest = Extract<PendingRequest, { kind: 'question' }>

function QuestionCard({ request, sending, answer }: { request: QuestionRequest; sending: boolean; answer: (a: RequestAnswer) => void }) {
  const [picks, setPicks] = useState<Record<string, string[]>>({})
  const [freeText, setFreeText] = useState<Record<string, string>>({})
  const answers = readyAnswers(request.questions, picks, freeText, sending)
  const toggle = (q: Question, label: string, on: boolean) =>
    setPicks((p) => {
      const current = p[q.question] ?? []
      return { ...p, [q.question]: q.multiSelect ? (on ? [...current, label] : current.filter((l) => l !== label)) : [label] }
    })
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
                checked={visiblePicks(picks[q.question], freeText[q.question]).includes(o.label)}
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
            <input type="text" value={freeText[q.question] ?? ''} onChange={(e) => setFreeText({ ...freeText, [q.question]: e.target.value })} />
          </label>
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
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const answer = (a: RequestAnswer) => {
    const sent = sendAnswer(sessionKey, request.id, () => window.wwg.answer(sessionKey, request.id, a))
    if (!sent) return
    setError(null)
    setSending(true)
    sent.catch((err) => {
      setError(errorText(err))
      setSending(false)
    })
  }
  return (
    <section className="card" data-session-key={sessionKey} data-request={request.id} data-kind={request.kind} tabIndex={-1} aria-label={request.kind === 'question' ? '질문' : '권한 요청'}>
      {request.kind === 'question' ? (
        <QuestionCard sending={sending} request={request} answer={answer} />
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
