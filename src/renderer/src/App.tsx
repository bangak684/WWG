import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { SessionList } from './SessionList'
import { initialState, reducer } from './store'

// Electron이 붙이는 "Error invoking remote method ..." 머리말을 뗀다
export const errorText = (err: unknown): string => String(err instanceof Error ? err.message : err).replace(/^Error invoking remote method '[^']*': (Error: )?/, '')

export function App() {
  const [state, dispatch] = useReducer(reducer, initialState)
  const [notice, setNotice] = useState<string | null>(null)
  const latest = useRef(state)
  latest.current = state

  // 실패한 요청은 목록 위에 한 줄로 알린다
  const run = useCallback((work: Promise<unknown>) => {
    setNotice(null)
    work.catch((err) => setNotice(errorText(err)))
  }, [])
  const refreshList = useCallback((dir: string) => run(window.wwg.sessions(dir).then((sessions) => dispatch({ type: 'list', dir, sessions }))), [run])
  const setWorkspaces = useCallback((dirs: string[]) => {
    dispatch({ type: 'workspaces', dirs })
    dirs.forEach(refreshList)
  }, [refreshList])

  useEffect(() => {
    run(window.wwg.workspaces().then(setWorkspaces))
    const unsubscribe = window.wwg.onEvent((event) => {
      dispatch({ type: 'event', event })
      // 차례가 끝나면 제목과 최근 순서가 바뀌므로 그 폴더의 목록을 다시 읽는다
      const dir = event.type === 'patch' && event.patch.state === 'idle' ? latest.current.views[event.key]?.dir : undefined
      if (dir) refreshList(dir)
    })
    // 다른 곳(터미널 등)에서 만든 세션을 창으로 돌아올 때 반영한다
    const onFocus = () => latest.current.workspaces.forEach(refreshList)
    window.addEventListener('focus', onFocus)
    return () => {
      unsubscribe()
      window.removeEventListener('focus', onFocus)
    }
  }, [run, refreshList, setWorkspaces])

  return (
    <div className="app">
      <SessionList
        state={state}
        notice={notice}
        onOpen={(dir, sessionId) => run(window.wwg.open(dir, sessionId).then((view) => dispatch({ type: 'opened', view })))}
        onSelect={(key) => dispatch({ type: 'select', key })}
        onAddWorkspace={() => run(window.wwg.addWorkspace().then(setWorkspaces))}
        onRemoveWorkspace={(dir) => run(window.wwg.removeWorkspace(dir).then(setWorkspaces))}
      />
      <main className="chat">
        <p className="empty">왼쪽에서 세션을 고르거나 새 세션을 시작하세요.</p>
      </main>
      <aside className="rail" />
    </div>
  )
}
