import { useLayoutEffect, useRef, useState } from 'react'
import type { AgentChoice } from '../../shared/types'
import { agentName, folderName } from './workspace'
import { errorText } from './chatLogic'
import { useBackdropClose } from './useBackdropClose'

export type BatchRequest = { dir: string; agents: string[]; text: string; worktree: boolean }
export function Batch({ dir, agents, first, worktree, onPrepare, onClose }: {
  dir: string; agents: AgentChoice[]; first: string; worktree: boolean
  onPrepare: (request: BatchRequest) => Promise<void>; onClose: () => void
}) {
  const box = useRef<HTMLDialogElement>(null)
  const [chosen, setChosen] = useState([first])
  const [isolated, setIsolated] = useState(worktree)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const backdrop = useBackdropClose(!busy)
  useLayoutEffect(() => { box.current?.showModal() }, [])
  const launch = async () => {
    if (busy || chosen.length < 2) return
    setBusy(true)
    try {
      await onPrepare({ dir, agents: chosen, text, worktree: isolated })
      onClose()
    } catch (err) { setError(errorText(err)) }
    finally { setBusy(false) }
  }
  return <dialog className="batch" ref={box} aria-label="여러 CLI로 열기" onCancel={(e) => { if (busy) e.preventDefault() }} onClose={onClose} {...backdrop}>
    <h2>여러 CLI로 열기</h2>
    <p title={dir}>{folderName(dir)}에서 CLI마다 탭을 엽니다. 메시지는 각 탭에서 직접 보낼 때까지 초안으로 남습니다.</p>
    <fieldset disabled={busy}>
      <legend>함께 열 CLI 선택</legend>
      {agents.map(({ id }) => <label key={id}>
        <input type="checkbox" checked={chosen.includes(id)} onChange={(e) => setChosen(e.target.checked ? [...chosen, id] : chosen.filter((v) => v !== id))} />
        {agentName(id, agents)}
      </label>)}
    </fieldset>
    <textarea disabled={busy} aria-label="공통 초안" placeholder="각 탭에서 시작할 공통 초안 (선택)" value={text} rows={4} onChange={(e) => setText(e.target.value)} />
    <label><input type="checkbox" checked={isolated} disabled={busy} onChange={(e) => setIsolated(e.target.checked)} />CLI마다 별도 워크트리 만들기</label>
    <p>{isolated ? '각 탭에 현재 커밋 기준의 새 브랜치와 작업 폴더를 만듭니다.' : '같은 폴더를 사용합니다. 동시에 같은 파일을 수정하면 충돌할 수 있습니다.'}</p>
    {error && <p className="notice" role="alert">{error}</p>}
    <footer>
      <button className="button" disabled={busy} onClick={onClose}>취소</button>
      <button className="button button-primary" disabled={busy || chosen.length < 2} onClick={() => void launch()}>
        {busy ? '준비 중…' : chosen.length < 2 ? 'CLI 두 개 이상 선택' : chosen.length + '개 탭 열기'}
      </button>
    </footer>
  </dialog>
}
