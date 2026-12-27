import { searchLabel, searchTerms } from './workspace'
import type { AgentChoice, PendingRequest, SessionView } from '../../shared/types'
import { allRows, rowId, type AppState, type Found } from './store'

export type Shortcut = { type: 'home' } | { type: 'tab'; delta: 1 | -1 } | { type: 'nextWaiting' } | { type: 'find' } | { type: 'new' } | { type: 'jump'; index: number } | { type: 'interrupt' } | { type: 'approve' } | { type: 'deny' } | { type: 'settings' } | { type: 'list' } | { type: 'rail' } | { type: 'focus' } | { type: 'search' } | { type: 'step'; delta: 1 | -1 }

type KeyInput = { code: string; metaKey: boolean; shiftKey: boolean; altKey: boolean; ctrlKey: boolean; defaultPrevented?: boolean; isComposing?: boolean; repeat?: boolean }

export function rowFocusStep(e: KeyInput) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.defaultPrevented || e.isComposing) return 0
  return e.code === 'ArrowUp' ? -1 : e.code === 'ArrowDown' ? 1 : 0
}

export function repeatedPermissionKey(e: KeyInput): boolean {
  if (!e.repeat || !e.metaKey || e.ctrlKey || e.altKey || e.isComposing || e.defaultPrevented) return false
  return e.shiftKey ? e.code === 'Backspace' : e.code === 'Enter'
}

// 글쇠 자리(code)로 읽는다. 한글 입력 상태에서는 key가 'ㅏ'처럼 나와서 글자로는 맞출 수 없다
export function shortcutOf(e: KeyInput): Shortcut | null {
  if (!e.metaKey || e.ctrlKey || e.defaultPrevented || e.isComposing) return null
  if (repeatedPermissionKey(e)) return null
  if (e.altKey) return e.shiftKey ? null : e.code === 'ArrowDown' ? { type: 'step', delta: 1 } : e.code === 'ArrowUp' ? { type: 'step', delta: -1 } : null
  if (e.shiftKey && e.code === 'KeyL') return e.repeat ? null : { type: 'focus' }
  if (e.shiftKey) return e.code === 'Backspace' ? { type: 'deny' } : e.code === 'KeyB' ? { type: 'rail' } : null
  const digit = /^Digit([1-9])$/.exec(e.code)
  if (digit) return { type: 'jump', index: Number(digit[1]) - 1 }
  switch (e.code) {
    case 'KeyL':
      return { type: 'home' }
    case 'BracketLeft':
    case 'BracketRight':
      return { type: 'tab', delta: e.code === 'BracketLeft' ? -1 : 1 }
    case 'KeyJ':
      return { type: 'nextWaiting' }
    case 'KeyK':
      return { type: 'find' }
    case 'KeyN':
      return { type: 'new' }
    case 'Period':
      return { type: 'interrupt' }
    case 'Enter':
      return { type: 'approve' }
    case 'Comma':
      return { type: 'settings' }
    case 'KeyB':
      return { type: 'list' }
    case 'KeyF':
      return { type: 'search' }
    default:
      return null
  }
}

export function permissionTarget(pending: PendingRequest[], focused?: string) {
  const current = pending.find((p) => p.id === focused)
  if (current?.kind === 'question' || !pending.some((p) => p.kind === 'permission')) return null
  return { id: (current ?? pending[0]).id, focus: !current && pending.length > 1 }
}

// 각 CLI의 도구 번호는 그 세션 안에서만 고유하다. 포커스가 다른 세션에 있으면 대신 승인하지 않는다.
export function groupPermissionTarget(leader: SessionView, views: Record<string, SessionView>, focused?: { key?: string; id?: string }, panelKey?: string) {
  // 패널 입력창에서 누른 단축키로 다른 세션이나 뒤쪽의 승인 요청에 답하지 않는다.
  if (panelKey && (focused?.key !== panelKey || !views[panelKey])) return null
  const sessions = panelKey ? [views[panelKey]] : leader.teamId && !leader.subagent
    ? [leader, ...Object.values(views).filter(v => v.key !== leader.key && v.teamId === leader.teamId)]
    : [leader]
  const requests = sessions.flatMap(v => v.pending.map(p => ({ key: v.key, request: p })))
  const current = focused && requests.find(item => item.key === focused.key && item.request.id === focused.id)
  if (focused && !current) return null
  const selected = current ?? requests[0]
  if (!selected) return null
  const result = permissionTarget(requests.map((item, i) => ({ ...item.request, id: String(i) })),
    current ? String(requests.indexOf(current)) : undefined)
  return result && { key: selected.key, id: selected.request.id, focus: result.focus }
}

// 화면에 보여 주는 단축키 안내. 앞의 넷은 빈 화면에도 나온다
export const KEYS: Array<[keys: string, does: string]> = [
  ['⌘N', '새 세션'],
  ['⌘K', '세션 찾기 · >로 기능 검색'],
  ['⌘I', '작업함 · 승인, 질문, 세션 초안'],
  ['⌘1–9', '실행 중인 세션으로'],
  ['⌘⌥↑↓', '목록의 이전·다음 세션으로'],
  ['⌘L', '작업 공간으로'],
  ['⌘[ / ⌘]', '이전·다음 열린 탭'],
  ['⌘J', '다음 확인 필요 세션으로'],
  ['⌘F', '대화 안에서 찾기'],
  ['⌘.', '중단'],
  ['⌘↩', '권한 요청 승인'],
  ['⌘⇧⌫', '권한 요청 거절'],
  ['⌘B', '왼쪽 목록 접기·펴기'],
  ['⌘⇧B', '오른쪽 요약 접기·펴기'],
  ['⌘⇧L', '대화 집중 모드 켜기·끄기'],
  ['⌘,', '설정'],
]

// 검색창을 연 동안 목록이 그대로면 제목과 폴더 이름을 한 번만 정규화한다.
export function createSessionSearch(state: AppState, agents: AgentChoice[] = []) {
  const rows = allRows(state)
  let labels: string[] | undefined
  const bodies = new Map<string, string>()
  return (query: string): Found[] => {
    const terms = searchTerms(query)
    if (!terms.length) return rows
    const index = labels ??= rows.map(item => searchLabel(item, agents))
    return rows.filter(({ row }, i) => {
      const label = index[i]
      if (terms.every(q => label.includes(q))) return true
      const key = row.key
      if (!key?.startsWith('chat:')) return false
      // 원격 대화만 본문까지 검색한다. 제목으로 찾을 수 있으면 긴 본문은 읽지 않는다.
      let body = bodies.get(key)
      if (body === undefined) {
        body = state.views[key]?.entries.map(e => 'text' in e ? e.text : '').join(' ').normalize('NFC').toLowerCase() ?? ''
        bodies.set(key, body)
      }
      return terms.every(q => label.includes(q) || body.includes(q))
    })
  }
}

export function findSessions(state: AppState, query: string, agents: AgentChoice[] = []): Found[] {
  return createSessionSearch(state, agents)(query)
}

export const PALETTE_PAGE = 50
export const foundId = ({ dir, row }: Found) => rowId(dir, row)

export function palettePage(results: Found[], limit: number, selected: string | null) {
  const at = selected === null ? -1 : results.findIndex((item) =>
    foundId(item) === selected || (item.row.key !== null && JSON.stringify([item.dir, item.row.key]) === selected))
  const current = results.length ? Math.max(0, at) : -1
  const shown = Math.max(limit, Math.ceil((current + 1) / PALETTE_PAGE) * PALETTE_PAGE)
  return { found: results.slice(0, shown), current }
}
