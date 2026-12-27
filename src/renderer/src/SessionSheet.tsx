import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react'
import { useBackdropClose } from './useBackdropClose'
import { ARCHIVE_DAYS } from '../../shared/archive'
import { errorText } from './chatLogic'
import { Glyph } from './Mark'
import { formState } from './formState'

// 창을 닫아도 속행하는 요청만 보관한다. 같은 기록을 다시 열면 입력과 결과도 함께 이어진다.
function newSheet(name: string) {
  return formState({ name, pending: '', error: '', saved: false })
}
const changes = new Map<string, ReturnType<typeof newSheet>>()

// 세션 하나의 이름 바꾸기, 고정, 보관, 영구 삭제. 영구 삭제는 메인 프로세스가 한 번 더 묻는다
export function SessionSheet({ sessionId, title, subagent, automatic, conflict, onRole, pinned, onTogglePin, onChanged, onClose }: {
  sessionId: string; title: string; subagent?: boolean; automatic?: boolean; conflict?: boolean
  onRole?: (value: boolean) => void; pinned: boolean; onTogglePin: () => void; onChanged: () => void; onClose: () => void
}) {
  const box = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const roleHelp = useId()
  const [sheet] = useState(() => changes.get(sessionId) ?? newSheet(title))
  const { name, pending, error, saved } = useSyncExternalStore(sheet.subscribe, sheet.read, sheet.read)
  const busy = !!pending || saved
  const running = () => changes.has(sessionId) || sheet.read().saved
  const previous = useRef<HTMLElement | null>(null)
  const backdrop = useBackdropClose(!busy)
  useLayoutEffect(() => {
    box.current?.showModal()
    input.current?.focus()
  }, [])
  useLayoutEffect(() => {
    if (saved) box.current?.close()
    if (busy || !box.current?.open) return
    if (document.activeElement === document.body || document.activeElement === box.current) previous.current?.focus()
    previous.current = null
  }, [busy, saved])
  // 렌더링 전에 두 번 눌러도 첫 동작만 시작한다. 삭제 확인을 취소하면 창을 유지한다.
  const run = async (status: string, work: () => Promise<unknown>) => {
    if (running() || conflict) return
    changes.set(sessionId, sheet)
    previous.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    sheet.update({ pending: status, error: '' })
    try {
      if (await work() === false) return
      onChanged()
      sheet.update({ saved: true })
    } catch (err) {
      sheet.update({ error: errorText(err) })
    } finally {
      changes.delete(sessionId)
      sheet.update({ pending: '' })
    }
  }
  const rename = (e: FormEvent) => {
    e.preventDefault()
    if (running()) return
    if (!name.trim()) {
      sheet.update({ error: '세션 이름을 입력하세요.' })
      input.current?.focus()
      return
    }
    if (name.trim() === title) box.current?.close()
    else void run('이름을 저장하고 있습니다…', () => window.wwg.renameSession(sessionId, name.trim()))
  }
  const close = () => {
    onClose()
    // 분류·고정 변경으로 이전 버튼이 사라지면 브라우저가 초점을 복원할 수 없다.
    requestAnimationFrame(() => {
      const modal = document.querySelector<HTMLDialogElement>('dialog[open]')
      if (document.activeElement !== document.body && document.activeElement !== modal) return
      if (modal) {
        if (modal.matches('.inbox')) modal.querySelector<HTMLElement>('nav [aria-pressed=true]')?.focus()
        return
      }
      const row = document.querySelector<HTMLElement>(`.row-more[data-session-id="${CSS.escape(sessionId)}"]`)
      const target = row ?? document.querySelector<HTMLElement>('.list .desk-open')
      target?.focus()
    })
  }
  return (
    <dialog ref={box} className="sheet" aria-label="세션 관리" onClose={close} {...backdrop}>
      {conflict ? <div className="form">
        <strong>같은 번호의 기록이 여러 개 있습니다</strong>
        <p role="alert">다른 폴더나 CLI에도 같은 세션 번호가 있습니다. 변경할 대화를 구분할 수 없어 이 기록의 관리 기능을 사용할 수 없습니다.</p>
        <div className="form-actions"><button type="button" className="button" onClick={() => box.current?.close()}>닫기</button></div>
      </div> : <form className="form" onSubmit={rename}>
        <div className="sheet-head">
          <strong>세션 관리</strong>
          <button type="button" className="icon-button" aria-label="세션 관리 닫기" onClick={() => box.current?.close()}><Glyph name="close" size={15}/></button>
        </div>
        <label>
          <span>세션 이름</span>
          <input ref={input} type="text" value={name} maxLength={120} required readOnly={busy} onChange={(e) => sheet.update({ name: e.target.value })} />
        </label>
        {!automatic && onRole && <>
          <label className="check role-toggle">
            <input type="checkbox" aria-describedby={roleHelp} checked={!!subagent} disabled={busy}
              onChange={(e) => { if (!running()) onRole(e.target.checked) }} /> 하위 에이전트 세션으로 표시
          </label>
          <small id={roleHelp}>분류는 바로 저장됩니다. 작업함의 ‘하위 기록’에서 되돌릴 수 있습니다.</small>
        </>}
        {error && <p className="notice" role="alert" tabIndex={0}>{error}</p>}
        <small>보관한 기록은 {ARCHIVE_DAYS}일 뒤 영구 삭제됩니다. 그전까지 설정의 보관함에서 복원할 수 있습니다.</small>
        {busy && <small role="status">{pending}</small>}
        <div className="form-actions" aria-busy={busy}>
          {(pinned || (!automatic && !subagent)) && <button type="button" className="button" disabled={busy}
            title={pinned ? '목록에서 고정을 풉니다' : '목록 맨 위의 고정 묶음에 둡니다'}
            onClick={() => { if (!running()) { onTogglePin(); box.current?.close() } }}>{pinned ? '고정 풀기' : '고정'}</button>}
          <button type="button" className="button" disabled={busy} title={`목록에서 숨깁니다. ${ARCHIVE_DAYS}일 뒤 기록까지 지워지고, 그 전에는 설정의 보관함에서 되살릴 수 있습니다`}
            onClick={() => void run('기록을 보관하고 있습니다…', () => window.wwg.archiveSession(sessionId))}>보관</button>
          <button type="button" className="button button-danger" disabled={busy} title="대화 기록 파일을 지웁니다. 되돌릴 수 없습니다"
            onClick={() => void run('영구 삭제를 확인하고 있습니다…', () => window.wwg.deleteSession(sessionId))}>영구 삭제</button>
          <span className="spacer" />
          <button type="submit" className="button button-primary" disabled={busy}>이름 저장</button>
        </div>
      </form>}
    </dialog>
  )
}
