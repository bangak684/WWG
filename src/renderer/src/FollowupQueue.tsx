import { useState } from 'react'
import type { FollowupAction, SessionView } from '../../shared/types'
import { errorText } from './chatLogic'
import { effortName } from './cli'
import { ConfirmButton } from './ConfirmButton'
import { Glyph } from './Mark'

export function effortLabel(view: SessionView, effort: string | null) {
  if (!effort) return '기본'
  return effortName(view.effortChoices.find(c=>c.value === effort) ?? { value: effort, displayName: effort })
}

export function FollowupQueue({ view, locked, onEdit, onError }: {
  view: SessionView; locked: boolean
  onEdit?: (text: string, effort: string | null) => void; onError: (error: string | null) => void
}) {
  const [busy, setBusy] = useState(false)
  const q = view.outbox
  if (!q?.items.length) return null
  const run = async (id: string, action: FollowupAction) => {
    if (busy) return
    setBusy(true)
    onError(null)
    try {
      const result = await window.wwg.followup(view.key, id, action)
      if (result) onEdit?.(result.text, result.effort)
    } catch (error) { onError(errorText(error)) }
    finally { setBusy(false) }
  }
  const lost = q.items.find(i=>i.backup==='failed')
  const switching = !!q.delivering || !!q.interrupting
  const failed = q.items.filter(i => i.issue).length
  const waiting = q.items.length - failed
  const status = q.interrupting ? '현재 답변 중단 중' : q.delivering ? '전송 준비 중' :
    q.paused ? '전송 보류' : !waiting ? '다음 질문은 계속 보낼 수 있습니다' :
    view.health?.connection === 'recovering' ? '연결 복원 후 자동 전송' :
    view.changingMode ? '권한 확인 후 자동 전송' :
    view.state === 'requires_action' ? '승인·답변 후 계속' :
    view.teamId ? '협업 종료 후 자동 전송' : '앞선 답변이 끝나면 순서대로 전송'
  return <div className="followup-list" aria-label="대기 메시지">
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
      const working = item.id === q.delivering || q.interrupting === item.id
      return <div key={item.id}><div className="followup-item">
        <span>{i+1}</span>
        <span className="followup-preview" title={item.preview}>{item.preview || '이미지'}{item.images > 0 && ' · 첨부 ' + item.images + '장'}</span>
        {!!view.effortChoices.length && <strong title="이 메시지에 적용할 추론 강도">{effortLabel(view, item.effort)}</strong>}
        {!working && <div className="followup-tools">
          {item.issue && <button type="button" className="quiet" disabled={busy || switching || !!q.paused}
            onClick={() => void run(item.id,'resend')}>다시 시도</button>}
          {!item.issue && view.state === 'running' && !view.teamId && !switching && <button type="button" className="quiet" disabled={busy}
            title="진행 중인 답변을 중단하고 이 메시지를 먼저 보냅니다." onClick={() => void run(item.id,'now')}>중단 후 전송</button>}
          {onEdit && !item.images && <button type="button" className="quiet" disabled={busy || locked}
            title={locked ? '입력창을 비운 뒤 수정하세요.' : '대기열에서 꺼내 입력창에서 고칩니다.'}
            onClick={() => void run(item.id,'edit')}>수정</button>}
          <ConfirmButton label={i+1+'번째 대기 메시지 삭제'} onConfirm={() => void run(item.id,'remove')}>×</ConfirmButton>
        </div>}
      </div>
      {item.issue && <small className="followup-note" role="alert">{item.issue}</small>}</div>
    })}</div>
  </div>
}
