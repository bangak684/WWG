import { useSyncExternalStore } from 'react'
import type { FollowupAction, SessionView } from '../../shared/types'
import { errorText } from './chatLogic'
import { effortName } from './cli'
import { ConfirmButton } from './ConfirmButton'
import { Glyph } from './Mark'

// 같은 대기열은 대화·오른쪽 패널·작업함에 동시에 보일 수 있다.
const pending = new Set<string>()
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
function setPending(key: string, busy: boolean) {
  if (busy) pending.add(key)
  else pending.delete(key)
  for (const listener of listeners) listener()
}

export function effortLabel(view: SessionView, effort: string | null) {
  if (!effort) return '기본'
  return effortName(view.effortChoices.find(c=>c.value === effort) ?? { value: effort, displayName: effort })
}

export function FollowupQueue({ view, displayState, locked, onEdit, onError }: {
  view: SessionView; displayState?: SessionView['state']; locked: boolean
  onEdit?: (text: string, effort: string | null) => void; onError: (error: string | null) => void
}) {
  const isPending = () => pending.has(view.key)
  const busy = useSyncExternalStore(subscribe, isPending, isPending)
  const q = view.outbox
  if (!q?.items.length) return null
  const run = async (id: string, action: FollowupAction) => {
    if (isPending()) return
    setPending(view.key, true)
    try {
      onError(null)
      const result = await window.wwg.followup(view.key, id, action)
      if (result) onEdit?.(result.text, result.effort)
    } catch (error) { onError(errorText(error)) }
    finally { setPending(view.key, false) }
  }
  const lost = q.items.find(i=>i.backup==='failed')
  const switching = !!q.delivering || !!q.interrupting
  const failed = q.items.filter(i => i.issue).length
  const waiting = q.items.length - failed
  const waitsForChildren = !!view.teamId || view.subagents?.some(r => r.state === 'running' || r.state === 'requires_action')
  const status = q.interrupting ? '현재 답변 중단 중' : q.delivering ? '전송 준비 중' :
    q.paused ? waiting ? '전송 보류' : '전송 재개 후 다시 시도하세요' : !waiting ? '다음 질문은 계속 보낼 수 있습니다' :
    view.health?.connection === 'recovering' ? '연결 복원 후 자동 전송' :
    view.changingMode ? '권한 확인 후 자동 전송' :
    view.state === 'requires_action' || view.pending.length ? '승인·답변 후 계속' :
    waitsForChildren && displayState === 'requires_action' ? '하위 승인·답변과 작업 종료 후 전송' :
    view.teamId ? '협업 종료 후 자동 전송' :
    view.tasks.some(t => t.status === 'running') ? '백그라운드 작업 종료 후 전송' :
    waitsForChildren && displayState === 'running' && view.state !== 'running' ? '하위 작업 종료 후 전송' : '앞선 답변이 끝나면 순서대로 전송'
  return <div className="followup-list" role="group" aria-label="대기 메시지" aria-busy={busy}>
    <div className="followup-top">
      <Glyph name="clock" size={13} />
      {waiting > 0 && <strong>대기 {waiting}개</strong>}
      {failed > 0 && <strong>미전송 {failed}개</strong>}
      <span role="status">{status}</span>
      {(waiting > 0 || q.paused) && <button className="quiet" type="button" disabled={busy || switching} onClick={() => void run(q.items[0].id, q.paused ? 'resume' : 'pause')}>
        {q.paused ? '전송 재개' : '보류'}</button>}
    </div>
    {lost && <div className="followup-retry" role="alert">종료하면 복구할 수 없는 글이 있습니다.
      <button className="quiet" type="button" disabled={busy || switching} onClick={()=>void run(lost.id,'retry')}>저장 다시 시도</button>
    </div>}
    {q.paused && <small className="followup-note">{q.paused}</small>}
    <div className="followup-scroll">{q.items.map((item,i) => {
      const effort = view.effortChoices.length ? effortLabel(view, item.effort) : undefined
      const working = item.id === q.delivering || q.interrupting === item.id
      return <div key={item.id}><div className="followup-item">
        <span>{i+1}</span>
        <span className="followup-preview" title={item.preview}>{item.preview || '이미지'}{item.images > 0 && ' · 첨부 ' + item.images + '장'}</span>
        {effort && <strong title={'이 메시지의 추론 강도 · ' + effort}>{effort}</strong>}
        {!working && <div className="followup-tools" role="group" aria-label={i+1+'번째 메시지'}>
          {item.issue && <button type="button" className="quiet" disabled={busy || switching || !!q.paused}
            onClick={() => void run(item.id,'resend')}>다시 시도</button>}
          {!item.issue && view.state === 'running' && !view.pending.length && !view.teamId && !switching && <button type="button" className="quiet" disabled={busy}
            title="진행 중인 답변을 중단하고 이 메시지를 먼저 보냅니다." onClick={() => void run(item.id,'now')}>중단 후 전송</button>}
          {onEdit && !item.images && <button type="button" className="quiet" disabled={busy || locked}
            title={locked ? '입력창을 비운 뒤 수정하세요.' : '대기열에서 꺼내 입력창에서 고칩니다.'}
            onClick={() => void run(item.id,'edit')}>수정</button>}
          <ConfirmButton label={i+1+'번째 대기 메시지 삭제'} disabled={busy} onConfirm={() => void run(item.id,'remove')}>×</ConfirmButton>
        </div>}
      </div>
      {item.issue && <small className="followup-note" role="alert">{item.issue}</small>}</div>
    })}</div>
  </div>
}
