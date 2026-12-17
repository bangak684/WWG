import { DESKTOP, DOT, ended, chatAgent, STATUSES, type DeskAction, type DeskSnapshot, type Job, type ChatAgent } from '../../shared/desk'
import type { Entry, SessionView } from '../../shared/types'
import { IMAGE, IMAGE_TITLE, type ImageStatus } from '../../shared/image-generation'
import { chatUnread } from './deskHelpers'
import type { Found } from './store'

export const remoteName = (agent: string) => agent === IMAGE ? IMAGE_TITLE : agent === DOT ? 'ChatGPT Dot' : 'ChatGPT 앱'
export const remoteKey = (agent: ChatAgent, thread?: string) => thread ? 'chat:' + thread : 'new:chat:' + agent
export type Remote = { agent: ChatAgent; turns: Job[]; connected: boolean; poll: number; thread?: string }
export type RemoteActions = {
  link?: ImageStatus
  info: Remote
  connect: () => void
  open: (agent: ChatAgent) => void
  sent: (snapshot: DeskSnapshot) => void
}

function entries(turns: Job[]) {
  const result: Entry[] = []
  for (const j of [...turns].reverse()) {
    const files = j.files.map((f) => '📎 ' + f.name)
    result.push({ kind: 'user', id: j.id, text: [j.prompt, ...files].join('\n') })
    j.updates.forEach((u, index) => {
      const kind = u.kind === 'question' ? 'assistant' : u.kind === 'extra' || u.kind === 'answer' ? 'user' : 'note'
      result.push({ kind, id: j.id + ':' + index, text: u.kind === 'cancel' ? '취소를 요청했습니다.' : u.text })
    })
    if (j.answer) result.push({ kind: 'assistant', id: j.id + ':reply', text: j.answer })
    if (j.error) result.push({ kind: 'error', id: j.id + ':error', text: j.error })
    if (j.artifacts.length) result.push({ kind: 'note', id: j.id + ':files', text: j.artifacts.map((f) => f.name).join(', ') })
    if (!j.error && ['canceled','failed','stale'].includes(j.status)) result.push({ kind: 'note', id: j.id + ':status', text: STATUSES[j.status] })
  }
  return result
}

// 대화는 프로젝트 폴더나 CLI 세션을 만들지 않고 화면에서만 일반 세션으로 표현한다.
export function remoteSessions(data: DeskSnapshot | undefined, seen: Record<string, number>) {
  const groups = new Map<string, Job[]>()
  for (const j of data?.jobs ?? []) {
    if (!chatAgent(j.agent)) continue
    const id = j.thread ?? j.id
    const list = groups.get(id) ?? []
    if (list.length && list[0].agent !== j.agent) continue
    list.push(j)
    groups.set(id, list)
  }
  const views: Record<string, SessionView> = {}
  const info: Record<string, Remote> = {}
  const unread: Record<string, true> = {}
  const rows: Found[] = []
  const add = (agent: ChatAgent, turns: Job[]) => {
    const last = turns[0]
    const thread = last?.thread ?? last?.id
    const key = remoteKey(agent, thread)
    const name = remoteName(agent)
    const active = last && !ended(last.status)
    const state = last?.status === 'waiting' ? 'requires_action' : active ? 'running' :
      last && ['failed', 'stale'].includes(last.status) ? 'error' : 'idle'
    const goal = turns.at(-1)?.prompt ?? null
    const prefix = turns.at(-1)?.roleName
    const title = (prefix ? prefix + ' · ' : '') + (goal?.trim().replace(/\s+/g, ' ').slice(0, 90) || name + ' 새 세션')
    const dot = agent === DOT
    info[key] = { agent, turns, thread, connected: agent !== IMAGE && !!(dot ? data?.bridge.url : data?.desktop.enabled),
      poll: agent === IMAGE ? 0 : (dot ? data?.bridge.lastPoll : data?.desktop.lastPoll) ?? 0 }
    views[key] = { key, agent, title, dir: '원격 대화', state, sessionId: null, provider: null, entries: entries(turns),
      model: last?.usedModel ?? null, effort: last?.usedEffort ?? null, turnStartedAt: active ? last.created : undefined,
      summary: { goal, todos: [], todoDone: 0, todoTotal: 0 }, git: null, streamingText: '', pending: [], tasks: [],
      permissionMode: null, contextPercent: null, effortChoices: [], usage: null, allowRules: [] }
    if (agent === IMAGE && last?.imageUsage) {
      Object.assign(views[key], last.imageUsage.context, { turnId: last.id, turnUsage: last.imageUsage.turn })
    }
    if (!thread) return
    if (chatUnread(last, seen[thread])) unread[key] = true
    rows.push({ dir: '원격 대화', row: { key, agent, sessionId: null, title, state,
      needsAnswer: state === 'requires_action', lastModified: last.updated, unread: !!unread[key],
      badge: active || state === 'error' ? STATUSES[last.status] : undefined } })
  }
  add(DOT, [])
  add(DESKTOP, [])
  add(IMAGE, [])
  for (const turns of groups.values()) if (chatAgent(turns[0].agent)) add(turns[0].agent, turns)
  rows.sort((a, b) => b.row.lastModified! - a.row.lastModified!)
  return { views, info, rows, unread }
}

export function remoteMessage(remote: Remote, text: string, files: string[]): DeskAction {
  const last = remote.turns[0]
  if (remote.agent === IMAGE) throw new Error('이미지 요청을 사용하세요.')
  if (!remote.connected) throw new Error('먼저 연결 설정을 확인하세요.')
  if (!text.trim()) throw new Error('메시지를 입력하세요.')
  if (last && !ended(last.status)) {
    if (files.length) throw new Error('진행 중인 대화에는 글만 추가할 수 있습니다.')
    if (text.length > 4000) throw new Error('추가 요청과 답변은 4,000자까지 보낼 수 있습니다.')
    return { type: last.status === 'waiting' ? 'answer' : 'extra', id: last.id, text: text.trim() }
  }
  if (text.length > 32000) throw new Error('메시지는 32,000자까지 보낼 수 있습니다.')
  return { type: 'chat', agent: remote.agent, thread: remote.thread, text: text.trim(), files }
}
