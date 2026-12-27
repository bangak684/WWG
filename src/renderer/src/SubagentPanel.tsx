import { useLayoutEffect, useRef, useState } from 'react'
import { CLAUDE, type SessionView } from '../../shared/types'
import { errorText, shouldSend } from './chatLogic'
import { Glyph } from './Mark'
import { RequestCard } from './RequestCard'
import { MiniThread, useComposerDraft } from './Chat'
import { STATE_LABEL, StateDot } from './SessionList'
import { TurnMeter } from './TurnMeter'
import { PermissionSelect, permissionChoices, permissionTiming } from './PermissionSelect'
import { isBusy, viewActivity } from './sessionActivity'
import { FollowupQueue, effortLabel } from './FollowupQueue'

// 요약에서 연 하위 대화는 메인 탭의 선택과 별개로 유지한다.
export function SubagentPanel({ view, cli, onClose, onOpenMain, meterState }: {
  view: SessionView
  meterState?: SessionView['state']
  cli: string
  onClose: () => void
  onOpenMain: () => void
}) {
  const body = useRef<HTMLDivElement>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const follow = useRef(true)
  const focusedRequest = useRef<string | undefined>(undefined)
  const rememberRequest = (target: EventTarget) => {
    focusedRequest.current = target instanceof Element ? target.closest<HTMLElement>('[data-request]')?.dataset.request : undefined
  }
  const { draft, current, update, setText, restore, finish } = useComposerDraft(view, true)
  const { text, sending, reading, images, files, nextEffort } = draft
  const [error, setError] = useState<string | null>(null)
  const state = view.pending.length ? 'requires_action' : meterState ?? viewActivity(view)
  const active = isBusy(state)
  const delegated = !!meterState && isBusy(meterState)
  const canQueue = view.agent !== CLAUDE || !!view.outbox
  const queued = canQueue && (active || !!view.outbox?.paused || view.outbox?.items.some(item => !item.issue))
  const attached = !!(images.length || files?.length)
  const missing = nextEffort != null && !view.effortChoices.some(choice => choice.value === nextEffort)
  const locked = sending || reading || attached || missing
  const lastId = view.entries.at(-1)?.id
  useLayoutEffect(() => {
    const el = body.current
    if (!el) return
    follow.current = true
    const first = el.querySelector<HTMLElement>('[data-request]')
    if (first) first.scrollIntoView({ block: 'start' })
    else el.scrollTop = el.scrollHeight
    if (!document.querySelector('dialog[open]')) (first ?? el).focus({ preventScroll: true })
    // 비동기 이미지 디코딩과 스트리밍으로 높이가 변해도 이전 대화를 읽을 때는 위치를 유지한다.
    const observer = new ResizeObserver(() => {
      if (follow.current && !el.querySelector('[data-request]')) el.scrollTop = el.scrollHeight
    })
    const thread = el.querySelector('.mini-thread')
    if (thread) observer.observe(thread)
    return () => observer.disconnect()
  }, [view.key])
  useLayoutEffect(() => {
    const el = body.current
    if (!el || !follow.current) return
    const request = el.querySelector<HTMLElement>('[data-request]')
    if (request) request.scrollIntoView({ block: 'nearest' })
    else el.scrollTop = el.scrollHeight
  }, [lastId, view.pending.length])
  useLayoutEffect(() => {
    const id = focusedRequest.current
    if (!id || view.pending.some(p => p.id === id)) return
    focusedRequest.current = undefined
    const el = body.current
    if (!el || document.activeElement !== document.body || document.querySelector('dialog[open]')) return
    // 응답한 단추가 사라져도 다음 단축키가 뒤쪽 상위 대화로 전달되지 않게 한다.
    const next = el.querySelector<HTMLElement>('[data-request]')
    next?.scrollIntoView({ block: 'nearest' })
    const target = next ?? el
    target.focus({ preventScroll: true })
  }, [view.pending])
  const send = async () => {
    const before = current()
    if (!before.text.trim() || before.sending || before.reading || locked || view.teamId || delegated) return
    update({ sending: true, error: null })
    setError(null)
    try {
      const sent = await window.wwg.send(view.key, before.text, undefined, before.nextEffort)
      finish(before, sent)
    } catch (err) {
      finish(before, false, errorText(err))
    }
  }
  return (
    <section className="subagent-panel" data-panel-key={view.key} aria-label="하위 에이전트 대화"
      onFocusCapture={e => rememberRequest(e.target)}
      onClickCapture={e => rememberRequest(e.target)}
      onKeyDown={e => {
        if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing || e.repeat || document.querySelector('dialog[open]')) return
        e.preventDefault()
        onClose()
      }}>
      <header className="subagent-panel-head">
        <div className="subagent-panel-title">
          <StateDot state={state} />
          <div>
            <h2 title={view.title}>{view.title || '하위 에이전트'}</h2>
            <p title={cli}>{STATE_LABEL[state]} · {cli}{view.parentKey ? ' · 하위 에이전트' : ''}</p>
          </div>
        </div>
        {!delegated && <button type="button" className="quiet" title="이 대화를 메인 탭으로 연다" onClick={onOpenMain}>메인으로</button>}
        <button type="button" className="icon-button" aria-label="하위 에이전트 패널 닫기" aria-keyshortcuts="Escape" title="닫기 (Esc)" onClick={onClose}>
          <Glyph name="close" size={14} />
        </button>
      </header>
      <div className="subagent-panel-body" ref={body} tabIndex={0} role="region" aria-label="하위 대화 내용"
        onScroll={e => {
          const el = e.currentTarget
          follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 32
        }}>
        {view.entries.length === 0 && !view.streamingText && !view.turnLive && !view.pending.length && !isBusy(view.state) && (
          <p className="none" role="status">{active ? '첫 응답을 기다리는 중…' : '아직 대화가 없습니다.'}</p>
        )}
        <MiniThread view={view} cli={cli} />
        {view.pending.map((request) => <RequestCard key={request.id} sessionKey={view.key} request={request} />)}
      </div>
      <footer className="subagent-panel-foot">
        {(view.turnId || view.turnLive || view.turnUsage) &&
          <TurnMeter key={view.turnId ?? view.key} id={view.turnId ?? view.key} view={meterState ? { ...view, state: meterState } : view} compact />}
        {(error || draft.error) && <p className="notice notice-error" role="alert">{error || draft.error}</p>}
        {delegated ? <small role="status">상위 대화에서 진행 중입니다. 작업이 끝나면 여기에서 이어 쓸 수 있습니다.</small> : view.teamId ? <>
          {view.teamRole === 'worker' && permissionChoices(view, []).length > 0 && <div className="member-permission">
            <PermissionSelect inline view={view} models={[]} onError={setError} />
            <small>{permissionTiming(view) ?? '이 담당자의 권한만 변경합니다.'}</small>
          </div>}
          {view.teamRole === 'reviewer' && <small>조사·검토 전용</small>}
        </> : <>
          <FollowupQueue view={view} displayState={state} locked={!!(text || locked)} onError={setError}
            onEdit={(message, effort) => { restore(message, effort); editor.current?.focus() }}/>
          {attached && <small role="status">첨부 파일이 있는 초안입니다. 메인 탭에서 확인하고 보내세요.</small>}
          {missing && <small role="alert">추론 강도를 메인 탭에서 다시 선택하세요.</small>}
          <form onSubmit={(e) => { e.preventDefault(); void send() }}>
            <textarea
              ref={editor} aria-label="하위 에이전트에 추가 지시"
              rows={1}
              value={text}
              placeholder={queued ? '추가로 지시할 내용 (대기열에 넣습니다)' : '하위 에이전트에 추가 지시'}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.keyCode === 229 || e.nativeEvent.isComposing) return
                if (e.key === 'Enter' && (e.repeat || (e.metaKey && view.pending.length))) e.preventDefault()
                else if (shouldSend(e.nativeEvent)) { e.preventDefault(); void send() }
              }}
            />
            <div className="subagent-panel-actions">
              {nextEffort !== undefined && !missing && <small>추론 강도 · {effortLabel(view, nextEffort)}</small>}
              {active && (
                <button type="button" className="button button-small" onClick={() => { void window.wwg.interrupt(view.key).catch((err) => setError(errorText(err))) }}>
                  <Glyph name="stop" size={12} />중단
                </button>
              )}
              <button type="submit" className="button button-primary button-small" disabled={!text.trim() || locked}>
                {sending ? '전송 중…' : queued ? '대기 추가' : '보내기'}
              </button>
            </div>
          </form>
        </>}
      </footer>
    </section>
  )
}
