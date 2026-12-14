import { useEffect, useState } from 'react'
import { ARCHIVE_DAYS, daysLeft, type Archived } from '../../shared/archive'
import { errorText } from './chatLogic'

// 보관한 세션. 되살리면 목록에 다시 나오고, 영구 삭제는 메인 프로세스가 한 번 더 묻는다
export function ArchiveList({ onChanged }: { onChanged: () => void }) {
  const [items, setItems] = useState<Archived[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = () => window.wwg.archived().then(setItems, (err) => setError(errorText(err)))
  useEffect(() => {
    void load()
  }, [])
  const run = (work: Promise<unknown>) => {
    setError(null)
    work.then(() => {
      onChanged()
      return load()
    }, (err) => setError(errorText(err)))
  }
  return (
    <>
      <p className="none">보관한 세션은 목록에서 숨기고 {ARCHIVE_DAYS}일 뒤에 대화 기록까지 지웁니다. 그 전에는 되살릴 수 있습니다.</p>
      {error && <p className="notice" role="alert">{error}</p>}
      {items?.length === 0 && <p className="none settings-empty">보관한 세션이 없습니다.</p>}
      <ul className="provider-list">
        {items?.map((a) => (
          <li key={a.sessionId}>
            <span className="provider-name" title={a.title}>{a.title}</span>
            <span className="provider-kind" title={a.dir}>{a.dir.split('/').filter(Boolean).at(-1)} · {daysLeft(a.archivedAt, Date.now())}일 뒤 삭제</span>
            <button className="button" onClick={() => run(window.wwg.restoreSession(a.sessionId))}>되살리기</button>
            <button className="button button-danger" onClick={() => run(window.wwg.deleteSession(a.sessionId))}>영구 삭제</button>
          </li>
        ))}
      </ul>
    </>
  )
}
