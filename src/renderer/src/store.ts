import { applyOps } from '../../shared/entries'
import type { Schedule, SessionMeta, SessionState, SessionView, WwgEvent } from '../../shared/types'

export type AppState = { workspaces: string[]; lists: Record<string, SessionMeta[]>; views: Record<string, SessionView>; selected: string | null; schedules?: Schedule[] }
export const initialState: AppState = { workspaces: [], lists: {}, views: {}, selected: null }

export type Action =
  | { type: 'workspaces'; dirs: string[] }
  | { type: 'list'; dir: string; sessions: SessionMeta[] }
  | { type: 'opened'; view: SessionView } // 화면 상태를 넣고 선택한다
  | { type: 'select'; key: string | null }
  | { type: 'event'; event: WwgEvent }

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'workspaces':
      return { ...state, workspaces: action.dirs }
    case 'list':
      return { ...state, lists: { ...state.lists, [action.dir]: action.sessions } }
    case 'opened':
      return { ...state, views: { ...state.views, [action.view.key]: action.view }, selected: action.view.key }
    case 'select':
      return { ...state, selected: action.key }
    case 'event': {
      const e = action.event
      if (e.type === 'opened') return state.views[e.view.key] ? state : { ...state, views: { ...state.views, [e.view.key]: e.view } }
      if (e.type === 'schedules') return { ...state, schedules: e.schedules }
      if (e.type === 'gone') {
        const { [e.key]: _gone, ...views } = state.views
        return { ...state, views, selected: state.selected === e.key ? null : state.selected }
      }
      const view = state.views[e.key]
      if (!view) return state
      if (e.type === 'select') return { ...state, selected: e.key }
      const next: SessionView =
        e.type === 'patch' ? { ...view, ...e.patch } : e.type === 'ops' ? { ...view, entries: applyOps(view.entries, e.ops) } : { ...view, streamingText: view.streamingText + e.text }
      return { ...state, views: { ...state.views, [e.key]: next } }
    }
  }
}

export type Row = { key: string | null; sessionId: string | null; agent: string; title: string; state: SessionState; needsAnswer: boolean; worktree?: string }

const withWorktree = (branch: string | undefined) => (branch ? { worktree: branch } : {})
const toRow = (view: SessionView, title = view.title): Row => ({ key: view.key, sessionId: view.sessionId, agent: view.agent, title, state: view.state, needsAnswer: view.state === 'requires_action', ...withWorktree(view.worktree?.branch) })

// 워크트리 세션은 원래 작업공간 아래에 묶는다
export const workspaceOf = (view: SessionView): string => view.workspace ?? view.dir

// 아직 목록에 없는 열린 세션(새 세션)을 위에, 목록의 세션을 아래에 둔다
export function rowsFor(state: AppState, dir: string): Row[] {
  const list = state.lists[dir] ?? []
  const listed = new Set(list.map((m) => m.sessionId))
  const views = Object.values(state.views).filter((v) => workspaceOf(v) === dir)
  const fresh = views.filter((v) => v.sessionId === null || !listed.has(v.sessionId)).reverse()
  return [
    ...fresh.map((v) => toRow(v)),
    ...list.map((m) => {
      const open = views.find((v) => v.sessionId === m.sessionId)
      return open ? toRow(open, m.title) : { key: null, sessionId: m.sessionId, agent: m.agent, title: m.title, state: 'idle' as const, needsAnswer: false, ...withWorktree(m.worktree?.branch) }
    }),
  ]
}

// 같은 세션은 어디서나 왼쪽 목록에 보이는 제목으로 부른다
export function titleOf(state: AppState, view: SessionView): string {
  return state.lists[workspaceOf(view)]?.find((m) => m.sessionId === view.sessionId)?.title ?? view.title
}

export function activeSessions(state: AppState): SessionView[] {
  return Object.values(state.views).filter((v) => v.state === 'running' || v.state === 'requires_action')
}

export function showActivePanel(state: AppState): boolean {
  return activeSessions(state).length >= 2
}

export function progressLabel(done: number, total: number): string {
  return total === 0 ? '—' : `${done}/${total}`
}

export const LIST_PAGE = 20
