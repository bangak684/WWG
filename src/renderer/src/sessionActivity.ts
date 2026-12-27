import type { SessionMeta, SessionState, SessionView, SubagentRun } from '../../shared/types'

type Sessions = { workerParents?: ReadonlyMap<string, string>; roleOverrides?: Record<string, boolean>; views: Record<string, SessionView>; lists: Record<string, SessionMeta[]> }
const identity = (dir: string, agent: string, id: string | null) => JSON.stringify([dir, agent, id])
export const sessionIdentity = (v: Pick<SessionView, 'dir' | 'agent' | 'sessionId'>) =>
  identity(v.dir, v.agent, v.sessionId)
const assigned = (v: SessionView) => v.subagent || v.parentKey || v.teamRole === 'worker' || v.teamRole === 'reviewer'
const background = (v: SessionView) => v.tasks.some(t => t.status === 'running')
const waiting = (v: SessionView) => v.state === 'requires_action' || v.pending.length > 0
// 직접 위임에서는 앞 차례 종료와 자동 전송 사이에 idle이 먼저 올 수 있다.
const advancing = (v: SessionView) => !!v.parentKey && v.state === 'idle' &&
  !v.outbox?.paused && !!v.outbox?.items.some(item => !item.issue)
export const isBusy = (state: SessionState) => state === 'running' || state === 'requires_action'

// 기록을 다시 열면 키가 바뀔 수 있다. 같은 이름의 다른 CLI·폴더로 승인을 보낼 수 없게 한다.
export function belongsToRun(parent: SessionView, run: SubagentRun, child: SessionView) {
  if (parent.key === child.key || child.agent !== run.agent || (child.parentKey && child.parentKey !== parent.key)) return false
  if (child.dir !== parent.dir && !(child.teamId && child.teamId === parent.teamId)) return false
  return child.sessionId && run.sessionId ? child.sessionId === run.sessionId : child.key === run.key
}

function ownActivity(view: SessionView): SessionState {
  if (waiting(view)) return 'requires_action'
  if (background(view) || advancing(view) || (view.teamId && !assigned(view))) return 'running'
  return view.state
}

// 전체 목록이 없는 대화·패널에서도 백그라운드 작업과 도구 위임을 반영한다.
export function viewActivity(view: SessionView): SessionState {
  const state = ownActivity(view)
  if (state === 'requires_action' || view.subagents?.some(run => run.state === 'requires_action')) return 'requires_action'
  return view.subagents?.some(run => run.state === 'running') ? 'running' : state
}

export function activityChanged(before: SessionView, after: SessionView) {
  if (before.parentKey !== after.parentKey || before.teamRole !== after.teamRole ||
      (before.outbox !== after.outbox && advancing(before) !== advancing(after)) ||
      (before.tasks !== after.tasks && background(before) !== background(after))) return true
  if (before.subagents === after.subagents) return false
  const a = before.subagents ?? []
  const b = after.subagents ?? []
  // 도구가 토큰 속도만 갱신할 때는 모든 폴더의 검색 색인과 정렬을 유지한다.
  return a.length !== b.length || a.some((run, i) => run.key !== b[i].key ||
    run.sessionId !== b[i].sessionId || run.agent !== b[i].agent || run.state !== b[i].state || run.title !== b[i].title)
}

// 세션의 실제 실행·전송 상태와 화면에 보여 줄 그룹 활동은 따로 계산한다.
// 같은 ID를 쓰는 다른 폴더·CLI의 대화를 하위 세션으로 잘못 숨기지 않는다.
export function sessionActivity({ views, lists, roleOverrides, workerParents }: Sessions) {
  const sessions = Object.values(views)
  const childIds = new Set<string>()
  const childKeys = new Set<string>()
  const parents = new Map<string, string>()
  const leaders = new Map<string, string>()
  const byId = new Map<string, string>()
  const linked = new Map<string, string[]>()
  const states = new Map<string, SessionState>()
  const requests = new Map<string, string>()
  const unopenedRequests = new Map<string, { parent: string; run: SubagentRun }>()
  const unopenedIds = new Set<string>()
  const mark = (v: SessionView) => {
    childKeys.add(v.key)
    if (v.sessionId) childIds.add(identity(v.dir, v.agent, v.sessionId))
  }
  for (const metas of Object.values(lists)) for (const m of metas) {
    if (m.subagent || m.parent || roleOverrides?.[m.sessionId] === true) childIds.add(identity(m.dir, m.agent, m.sessionId))
  }
  for (const v of sessions) {
    if (v.sessionId) {
      const id = identity(v.dir, v.agent, v.sessionId)
      byId.set(id, v.key)
      // 새 세션은 목록 메타데이터가 도착하기 전에도 화면에서 직접 분류할 수 있다.
      if (childIds.has(id) || roleOverrides?.[v.sessionId] === true) mark(v)
    }
    if (assigned(v)) mark(v)
    if (v.teamId && !assigned(v) && !childKeys.has(v.key)) leaders.set(v.teamId, v.key)
    states.set(v.key, ownActivity(v))
  }
  const rollUp = (key: string, state: SessionState, child?: string) => {
    if (state === 'requires_action') {
      states.set(key, state)
      if (child && !requests.has(key)) requests.set(key, child)
    } else if (state === 'running' && states.get(key) !== 'requires_action') states.set(key, state)
  }
  const target = (parent: SessionView, run: SubagentRun) => {
    const direct = views[run.key]
    if (direct && belongsToRun(parent, run, direct)) return direct.key
    const key = run.sessionId && byId.get(identity(parent.dir, run.agent, run.sessionId))
    return key && belongsToRun(parent, run, views[key]) ? key : undefined
  }
  for (const parent of sessions) for (const run of parent.subagents ?? []) {
    const id = run.sessionId && identity(parent.dir, run.agent, run.sessionId)
    const key = target(parent, run)
    const child = key ? views[key] : undefined
    if (run.key === parent.key || (id && id === sessionIdentity(parent))) continue
    if (!child && (views[run.key] || (id && byId.has(id)))) continue
    if (id) childIds.add(id)
    if (child) {
      parents.set(child.key, parent.key)
      mark(child)
    }
    // 화면을 다시 불러오면 상위의 요약이 먼저 복원된다. 상세 요청은 사용자가 열 때만 가져온다.
    // 도구로 실행한 작업의 승인은 이미 부모에게 오므로 중복 집계하지 않는다.
    const tool = run.key.startsWith('tool:')
    if (!child && !tool && run.state === 'requires_action' && id && !unopenedIds.has(id)) {
      unopenedIds.add(id)
      unopenedRequests.set(run.key, { parent: parent.key, run })
      rollUp(parent.key, run.state, run.key)
    } else if (!child || tool) rollUp(parent.key, run.state)
  }
  for (const child of sessions) {
    // 새 키로 복원한 하위 세션에만 역할이 있어도 같은 원본의 예전 화면까지 분류한다.
    if (child.sessionId && childIds.has(sessionIdentity(child))) childKeys.add(child.key)
    if (!childKeys.has(child.key)) continue
    const assignedParent = child.parentKey ?? (child.teamId && leaders.get(child.teamId)) ?? parents.get(child.key)
    const parent = assignedParent ?? (!child.teamId && workerParents?.get(child.key))
    if (!parent || parent === child.key || !views[parent]) continue
    parents.set(child.key, parent)
    // 예전 협업을 읽기만 해도 현재 요약에 모든 과거 담당자가 다시 나타나지는 않게 한다.
    if (!assignedParent && !isBusy(states.get(child.key)!)) continue
    const members = linked.get(parent)
    if (members) members.push(child.key)
    else linked.set(parent, [child.key])
    rollUp(parent, states.get(child.key)!, child.key)
  }
  // 새 연결과 기존 연결이 겹치면 요청이 있는 쪽, 실행 중인 쪽, 먼저 연 쪽 순으로 한 행만 쓴다.
  // 번호가 없는 새 대화들은 각기 다른 세션이다.
  const rows = new Map<string | SessionView, string>()
  const priority = (key: string) => states.get(key) === 'requires_action' ? 2 : states.get(key) === 'running' ? 1 : 0
  for (const view of sessions) {
    const id = view.sessionId === null ? view : sessionIdentity(view)
    const prior = rows.get(id)
    if (!prior || priority(view.key) > priority(prior)) rows.set(id, view.key)
  }
  return {
    childKeys, parents, linked, requests, unopenedRequests, target, rowKeys: [...rows.values()],
    childMeta: (m: SessionMeta) => childIds.has(identity(m.dir, m.agent, m.sessionId)),
    state: (v: SessionView) => states.get(v.key) ?? v.state,
    project(v: SessionView) {
      const state = states.get(v.key) ?? v.state
      return state === v.state ? v : { ...v, state }
    },
  }
}

export type SessionActivity = ReturnType<typeof sessionActivity>
export type SummaryRun = SubagentRun & { queueLabel?: string }

function queueLabel(queue: SessionView['outbox']) {
  if (!queue?.items.length) return
  if (queue.paused) return '전송 보류'
  const failed = queue.items.filter(item => item.issue).length
  const ready = queue.items.length - failed
  return [failed && '미전송 ' + failed + '개', ready && '대기 ' + ready + '개'].filter(Boolean).join(' · ')
}

// 본문 수신 중에는 호출하지 않는다. 실제로 작업이 끝난 경우에만 열린 세션끼리 모아 본다.
export function completedGroup(before: SessionView, after: SessionView, views: Sessions['views'], workerParents?: Sessions['workerParents']) {
  if (before.teamId || after.teamId || !isBusy(viewActivity(before)) || isBusy(viewActivity(after))) return null
  const activity = sessionActivity({ views, lists: {}, workerParents })
  const owner = views[activity.parents.get(after.key) ?? after.key]
  return isBusy(activity.state(owner)) ? null : owner.key
}

// 수동 분류를 되돌릴 때 원래 위임된 세션까지 일반 대화로 풀리지 않게 원본을 확인한다.
export function automaticChild({ views, lists }: Sessions, sessionId: string) {
  return Object.values(lists).some(list => list.some(m => m.sessionId === sessionId && (m.subagent || m.parent))) ||
    Object.values(views).some(v => (v.sessionId === sessionId && assigned(v)) ||
      v.subagents?.some(run => run.sessionId === sessionId || views[run.key]?.sessionId === sessionId))
}

// 왼쪽에 표시하는 한 행에 상위 요청과 여러 담당자의 요청이 함께 있을 수 있다.
export function waitingTargets(parent: string, views: Sessions['views'], activity: SessionActivity) {
  const owner = views[parent]
  if (!owner) return []
  const children = (activity.linked.get(parent) ?? []).filter(key => views[key] && waiting(views[key]))
  for (const [key, item] of activity.unopenedRequests) if (item.parent === parent) children.push(key)
  return owner.pending.length || children.length === 0 ? [parent, ...children] : children
}

// 팀 배정표보다 먼저 도착한 열린 뷰도 표시한다. 같은 도구 기록을 열어도 행이 늘어나지 않는다.
export function summaryRuns(parent: SessionView, runs: SubagentRun[], views: Sessions['views'], activity: SessionActivity) {
  const members = new Map<string, SummaryRun>(runs.map(run => [run.key, run]))
  const bySession = new Map(runs.flatMap(r => r.sessionId ? [[identity(parent.dir, r.agent, r.sessionId), r] as const] : []))
  for (const key of activity.linked.get(parent.key) ?? []) {
    const child = views[key]
    if (!child) continue
    const old = members.get(key) ?? (child.sessionId ? bySession.get(identity(child.dir, child.agent, child.sessionId)) : undefined)
    if (old?.key.startsWith('tool:') && !isBusy(activity.state(child))) continue
    const state = activity.state(child)
    const run: SummaryRun = {
      key, agent: child.agent, sessionId: child.sessionId, title: old?.title || child.title,
      startedAt: old?.startedAt ?? child.turnStartedAt ?? 0,
      state: isBusy(state) || !old || !child.teamId ? state : old.state,
      endedAt: isBusy(state) ? undefined : old?.endedAt,
      queueLabel: queueLabel(child.outbox),
      turnLive: child.turnLive ?? old?.turnLive, turnUsage: child.turnUsage ?? old?.turnUsage,
      turnUsageInterim: child.turnUsageInterim ?? old?.turnUsageInterim,
    }
    if (old && old.key !== key) members.delete(old.key)
    members.set(key, run)
  }
  const rank = (run: SubagentRun) => run.state === 'requires_action' ? 0 : run.state === 'running' ? 1 : 2
  const seen = new Set<string>()
  return [...members.values()].sort((a, b) => rank(a) - rank(b)).filter(run => {
    if (!run.sessionId) return true
    const id = identity(parent.dir, run.agent, run.sessionId)
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
}
