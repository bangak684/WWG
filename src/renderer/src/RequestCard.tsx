import { useState } from 'react'
import type { PendingRequest, Question, RequestAnswer } from '../../shared/types'
import { buildAnswers, clip, errorText, toolSummary } from './chatLogic'

const DETAIL_LIMIT = 20_000

type QuestionRequest = Extract<PendingRequest, { kind: 'question' }>

function QuestionCard({ request, answer }: { request: QuestionRequest; answer: (a: RequestAnswer) => void }) {
  const [picks, setPicks] = useState<Record<string, string[]>>({})
  const [freeText, setFreeText] = useState<Record<string, string>>({})
  const answers = buildAnswers(request.questions, picks, freeText)
  const complete = request.questions.every((q) => q.question in answers)
  const toggle = (q: Question, label: string, on: boolean) =>
    setPicks((p) => {
      const current = p[q.question] ?? []
      return { ...p, [q.question]: q.multiSelect ? (on ? [...current, label] : current.filter((l) => l !== label)) : [label] }
    })
  return (
    <>
      <h2>질문</h2>
      {request.questions.map((q, i) => (
        <fieldset key={i}>
          <legend>
            {q.header && <span className="chip">{q.header}</span>}
            {q.question}
          </legend>
          {q.options.map((o) => (
            <label key={o.label} className="option">
              <input
                type={q.multiSelect ? 'checkbox' : 'radio'}
                name={`${request.id}:${i}`}
                checked={(picks[q.question] ?? []).includes(o.label)}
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
        <button className="button button-primary" disabled={!complete} onClick={() => answer({ kind: 'answers', answers })}>답변 보내기</button>
        <button className="button" onClick={() => answer({ kind: 'deny' })}>닫기</button>
      </div>
    </>
  )
}

export function RequestCard({ sessionKey, request }: { sessionKey: string; request: PendingRequest }) {
  const [error, setError] = useState<string | null>(null)
  const answer = (a: RequestAnswer) => {
    window.wwg.answer(sessionKey, request.id, a).catch((err) => setError(errorText(err)))
  }
  return (
    <section className="card" data-permission={request.kind === 'permission' ? request.id : undefined} tabIndex={request.kind === 'permission' ? -1 : undefined}>
      {request.kind === 'question' ? (
        <QuestionCard request={request} answer={answer} />
      ) : (
        <>
          <h2>권한 요청: {request.toolName}</h2>
          <p className="card-summary">{toolSummary(request.toolName, request.input)}</p>
          <pre>{clip(JSON.stringify(request.input, null, 2), DETAIL_LIMIT)}</pre>
          <div className="card-actions">
            <button className="button button-primary" title="⌘Enter" onClick={() => answer({ kind: 'allow' })}>승인<kbd>⌘↵</kbd></button>
            {request.always && request.always.length > 0 && (
              <button className="button" title={request.always.join('\n')} onClick={() => answer({ kind: 'allowAlways' })}>항상 허용</button>
            )}
            <button className="button" title="⌘Shift+Backspace" onClick={() => answer({ kind: 'deny' })}>거절<kbd>⌘⇧⌫</kbd></button>
          </div>
          {request.always && request.always.length > 0 && (
            <p className="card-note">항상 허용하면 이 폴더에서 다음부터 묻지 않습니다: {request.always.join(', ')}</p>
          )}
        </>
      )}
      {error && <p className="notice" role="alert">{error}</p>}
    </section>
  )
}
