import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useBackdropClose } from './useBackdropClose'
import { ARCHIVE_DAYS } from '../../shared/archive'
import { errorText } from './chatLogic'

// 세션 하나의 이름 바꾸기, 고정, 보관, 영구 삭제. 영구 삭제는 메인 프로세스가 한 번 더 묻는다
export function SessionSheet({ sessionId, title, subagent, onRole, pinned, onTogglePin, onChanged, onClose }: { sessionId: string; title: string; subagent?: boolean; onRole?: (value: boolean) => void; pinned: boolean; onTogglePin: () => void; onChanged: () => void; onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null)
  const backdrop = useBackdropClose()
  const [name, setName] = useState(title)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    box.current?.showModal()
  }, [])
  // 끝나면 목록을 다시 읽고 닫는다. done이 false면(삭제 취소) 그대로 둔다
  const run = (work: Promise<unknown>) => {
    setError(null)
    work.then((done) => {
      if (done === false) return
      onChanged()
      box.current?.close()
    }, (err) => setError(errorText(err)))
  }
  const rename = (e: FormEvent) => {
    e.preventDefault()
    if (name.trim() === title) box.current?.close()
    else run(window.wwg.renameSession(sessionId, name))
  }
  return (
    <dialog ref={box} className="sheet" aria-label="세션 관리" onClose={onClose} {...backdrop}>
      <form className="form" onSubmit={rename}>
        <label>
          <span>세션 이름</span>
          <input type="text" value={name} maxLength={120} required onChange={(e) => setName(e.target.value)} />
        </label>
        {onRole && <label className="role-toggle">
          <input type="checkbox" checked={!!subagent} onChange={(e) => onRole(e.target.checked)} /> 하위 에이전트 세션으로 표시
          <small>이 Mac의 목록에만 적용됩니다. 예전 기록의 분류를 직접 바꿀 수 있습니다.</small>
        </label>}
        {error && <p className="notice" role="alert">{error}</p>}
        <small>보관하면 {ARCHIVE_DAYS}일 뒤 기록까지 영구 삭제됩니다. 그전에는 설정의 보관함에서 되살릴 수 있습니다.</small>
        <div className="form-actions">
          <button type="button" className="button" title="목록 맨 위의 고정 묶음에 둡니다" onClick={() => { onTogglePin(); box.current?.close() }}>{pinned ? '고정 풀기' : '고정'}</button>
          <button type="button" className="button" title={`목록에서 숨깁니다. ${ARCHIVE_DAYS}일 뒤 기록까지 지워지고, 그 전에는 설정의 보관함에서 되살릴 수 있습니다`} onClick={() => run(window.wwg.archiveSession(sessionId))}>보관</button>
          <button type="button" className="button button-danger" title="대화 기록 파일을 지웁니다. 되돌릴 수 없습니다" onClick={() => run(window.wwg.deleteSession(sessionId))}>영구 삭제</button>
          <span className="spacer" />
          <button type="submit" className="button button-primary">이름 저장</button>
        </div>
      </form>
    </dialog>
  )
}
