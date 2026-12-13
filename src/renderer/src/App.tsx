import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import type { ProviderState } from '../../shared/providers'
import type { AgentChoice, LibraryItem } from '../../shared/types'
import { ActiveSessions } from './ActiveSessions'
import { Chat } from './Chat'
import { errorText } from './chatLogic'
import { Library } from './Library'
import { ProviderSettings } from './Providers'
import { Rail } from './Rail'
import { SessionList } from './SessionList'
import { initialState, reducer, titleOf, workspaceOf } from './store'

export function App() {
  const [state, dispatch] = useReducer(reducer, initialState)
  const [notice, setNotice] = useState<string | null>(null)
  const [agents, setAgents] = useState<AgentChoice[]>([])
  const [providers, setProviders] = useState<ProviderState>({ providers: [], folders: {}, secretsAvailable: false })
  const [showProviders, setShowProviders] = useState(false)
  const [library, setLibrary] = useState<LibraryItem[]>([])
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
    run(window.wwg.agents().then(setAgents))
    run(window.wwg.providers().then(setProviders))
    run(window.wwg.schedules().then((schedules) => dispatch({ type: 'event', event: { type: 'schedules', schedules } })))
    run(window.wwg.library().then(setLibrary))
    const unsubscribe = window.wwg.onEvent((event) => {
      dispatch({ type: 'event', event })
      // 차례가 끝나면 제목과 최근 순서가 바뀌므로 그 폴더의 목록을 다시 읽는다
      // 워크트리를 지워 세션이 빠졌을 때도 다시 읽는다. latest는 아직 이 이벤트 전의 상태다
      const changed = (event.type === 'patch' && event.patch.state === 'idle') || event.type === 'gone' ? latest.current.views[event.key] : undefined
      const dir = changed ? workspaceOf(changed) : undefined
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

  const view = state.selected ? (state.views[state.selected] ?? null) : null
  const select = (key: string) => dispatch({ type: 'select', key })

  return (
    <div className="app">
      <SessionList
        state={state}
        notice={notice}
        agents={agents}
        providers={providers}
        onFolderProvider={(dir, id) => run(window.wwg.setFolderProvider(dir, id).then(setProviders))}
        onShowProviders={() => setShowProviders(true)}
        onOpen={(dir, sessionId, agent, options) => run((options ? window.wwg.open(dir, sessionId, agent, options) : window.wwg.open(dir, sessionId, agent)).then((view) => dispatch({ type: 'opened', view })))}
        run={run}
        onSelect={select}
        onAddWorkspace={() => run(window.wwg.addWorkspace().then(setWorkspaces))}
        onRemoveWorkspace={(dir) => run(window.wwg.removeWorkspace(dir).then(setWorkspaces))}
        library={<Library items={library} onInstall={() => run(window.wwg.installLibrary().then((items) => items && setLibrary(items)))} onRemove={(name) => run(window.wwg.removeLibrary(name).then(setLibrary))} />}
      />
      <Chat view={view} title={view ? titleOf(state, view) : ''} />
      <aside className="rail" aria-label="세션 요약">
        {/* 세션을 바꾸면 모델 목록과 오류 표시를 새로 시작한다 */}
        <Rail key={view?.key ?? ''} view={view} providers={providers.providers} agentName={agents.find((a) => a.id === view?.agent)?.name ?? view?.agent ?? ''} onNotice={setNotice} />
        <ActiveSessions state={state} onSelect={select} />
      </aside>
      {showProviders && <ProviderSettings state={providers} onChange={setProviders} onClose={() => setShowProviders(false)} />}
    </div>
  )
}
