import { useEffect, useRef, useState } from 'react'
import { useBackdropClose } from './useBackdropClose'
import type { DiffLine, FileDiff, GitInfo } from '../../shared/types'
import { errorText } from './chatLogic'
import { diffCounts, diffMessage } from './diffLogic'
import { Glyph } from './Mark'

const SIGN: Record<DiffLine['kind'], string> = { add: '+', del: '−', ctx: ' ', hunk: '', note: '' }

type Loaded = { diff: FileDiff | null; error: string | null }

// 변경된 파일 하나의 diff를 읽는다. 에이전트가 파일을 또 바꾸면 git 정보가 새로 오므로 다시 읽는다
export function useDiff(sessionKey: string, path: string, git: GitInfo | null): Loaded {
  const [diff, setDiff] = useState<FileDiff | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    setError(null)
    window.wwg.diff(sessionKey, path).then(
      (d) => live && setDiff(d),
      (err) => live && setError(errorText(err)),
    )
    return () => {
      live = false
    }
  }, [sessionKey, path, git])
  return { diff, error }
}

// 바뀐 줄들. 창으로 띄운 diff와 오른쪽 Diff 보기가 같이 쓴다
export function DiffLines({ diff, error }: Loaded) {
  const lines = diff?.lines ?? []
  const message = diff ? diffMessage(diff) : null
  return (
    <>
      {error ? <p className="notice" role="alert">{error}</p> : !diff ? <p className="none">불러오는 중…</p> : message ? <p className="none">{message}</p> : (
        <div className="diff-lines" role="table" aria-label="바뀐 줄">
          {lines.map((l, i) => (
            <div key={i} role="row" className={`diff-line diff-${l.kind}`}>
              <span role="cell" className="ln" aria-label="이전 줄 번호">{l.oldNo ?? ''}</span>
              <span role="cell" className="ln" aria-label="새 줄 번호">{l.newNo ?? ''}</span>
              <span role="cell" className="diff-text"><span className="diff-sign">{SIGN[l.kind]}</span>{l.text}</span>
            </div>
          ))}
        </div>
      )}
      {diff?.truncated && <p className="none diff-cut">너무 길어서 앞부분 {lines.length}줄만 보여 줍니다.</p>}
    </>
  )
}

// 변경된 파일 하나의 diff를 창 위에 띄운다. Esc, 바깥 누르기, 닫기 단추로 닫는다
export function DiffView({ sessionKey, path, git, onClose }: { sessionKey: string; path: string; git: GitInfo | null; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const backdrop = useBackdropClose()
  const loaded = useDiff(sessionKey, path, git)
  const { diff } = loaded

  useEffect(() => {
    ref.current?.showModal()
  }, [])

  const close = () => ref.current?.close()
  const { added, deleted } = diffCounts(diff?.lines ?? [])
  const message = diff ? diffMessage(diff) : null

  return (
    <dialog ref={ref} className="diff" aria-label={`${path} 변경 내용`} onClose={onClose} {...backdrop}>
      <header className="diff-head">
        <Glyph name="file" size={14} />
        <h2 title={path}>{path}</h2>
        {diff && !message && <span className="file-stat"><span className="plus">+{added}</span> <span className="minus">−{deleted}</span></span>}
        <button className="button button-small" onClick={close}>닫기</button>
      </header>
      <div className="diff-body">
        <DiffLines {...loaded} />
      </div>
    </dialog>
  )
}
