import { useLayoutEffect, useRef, useState } from 'react'
import type { SessionView } from '../../shared/types'
import { errorText } from './chatLogic'
import { Glyph } from './Mark'
import { RequestCard } from './RequestCard'
import { MiniThread } from './Chat'
import { STATE_LABEL, StateDot } from './SessionList'
import { TurnMeter } from './TurnMeter'
import { PermissionSelect, permissionTiming } from './PermissionSelect'

// 사이드바에서 고른 하위 에이전트 세션을 오른쪽 패널에 보여 준다. 메인 대화는 그대로 둔다
export function SubagentPanel({ view, cli, onClose, onOpenMain, meterState }: {
  view: SessionView
  meterState?: SessionView['state']
  cli: string
  onClose: () => void
  onOpenMain: () => void
}) {
  const body = useRef<HTMLDivElement>(null)
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const active = view.state === 'running' || view.state === 'requires_action'
  const lastId = view.entries.at(-1)?.id
  useLayoutEffect(() => {
    const el = body.current
    if (el) el.scrollTop = el.scrollHeight
  }, [view.key, lastId, view.streamingText, view.pending.length])
  const send = async () => {
    const value = text.trim()
    if (!value || sending) return
    setSending(true)
    setError(null)
    try {
      await window.wwg.send(view.key, value)
      setText('')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setSending(false)
    }
  }
  return (
    <section className="subagent-panel" aria-label="하위 에이전트 대화">
      <header className="subagent-panel-head">
        <div className="subagent-panel-title">
          <StateDot state={view.state} />
          <div>
            <h2 title={view.title}>{view.title || '하위 에이전트'}</h2>
            <p>{cli} · {STATE_LABEL[view.state]}{view.parentKey ? ' · 하위 에이전트' : ''}</p>
          </div>
        </div>
        <button type="button" className="quiet" title="이 대화를 메인 탭으로 연다" onClick={onOpenMain}>메인으로</button>
        <button type="button" className="icon-button" aria-label="하위 에이전트 패널 닫기" title="닫기" onClick={onClose}>
          <Glyph name="close" size={14} />
        </button>
      </header>
      <div className="subagent-panel-body" ref={body}>
        {view.entries.length === 0 && !view.streamingText && !view.turnLive && (
          <p className="none" role="status">{active ? '첫 응답을 기다리는 중…' : '아직 대화가 없습니다.'}</p>
        )}
        <MiniThread view={view} cli={cli} />
        {view.pending.map((request) => <RequestCard key={request.id} sessionKey={view.key} request={request} />)}
      </div>
      <footer className="subagent-panel-foot">
        {(view.turnId || view.turnLive || view.turnUsage) &&
          <TurnMeter key={view.turnId ?? view.key} id={view.turnId ?? view.key} view={meterState ? { ...view, state: meterState } : view} compact />}
        {error && <p className="notice notice-error" role="alert">{error}</p>}
        {view.teamId ? <>
          {view.teamRole === 'worker' && <div className="member-permission">
            <PermissionSelect inline view={view} models={[]} onError={setError} />
            <small>{permissionTiming(view) ?? '이 담당자의 권한만 변경합니다.'}</small>
          </div>}
          {view.teamRole === 'reviewer' && <small>조사·검토 전용</small>}
        </> : <form onSubmit={(e) => { e.preventDefault(); void send() }}>
            <textarea
              aria-label="하위 에이전트에 추가 지시"
              rows={1}
              value={text}
              placeholder={active ? '추가로 지시할 내용 (대기열에 넣습니다)' : '하위 에이전트에 추가 지시'}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() }
              }}
            />
            <div className="subagent-panel-actions">
              {active && (
                <button type="button" className="button button-small" onClick={() => { void window.wwg.interrupt(view.key).catch((err) => setError(errorText(err))) }}>
                  <Glyph name="stop" size={12} />중단
                </button>
              )}
              <button type="submit" className="button button-primary button-small" disabled={!text.trim() || sending}>
                {sending ? '전송 중…' : '보내기'}
              </button>
            </div>
        </form>}
      </footer>
    </section>
  )
}
