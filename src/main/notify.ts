import { basename } from 'node:path'
import { notifies, type NotifyLevel } from '../shared/multi'
import { hasLiveSubagents } from '../shared/tasks'
import type { PendingRequest, SessionState, SessionView, WwgEvent } from '../shared/types'
import { redactDiagnostic } from './redact'

// 창을 보고 있지 않을 때 놓치면 안 되는 일을 macOS 알림으로 알린다.
// 승인·질문을 기다릴 때, 작업이 끝났을 때, 오류가 났을 때 세 가지다.
export type Notice = { key: string; kind: 'request' | 'done' | 'error'; title: string; body: string }

type Tracked = {
  team?: boolean; child?: boolean; tasks?: boolean; children?: boolean; queued?: boolean
  state: SessionState | null; title: string | null; pendingIds: Set<string>; lastAnswer: string | null; lastError: string | null
}

function busy(t: Tracked) {
  return t.state === 'running' || t.state === 'requires_action' || t.tasks || t.children || t.queued
}

function updateWork(t: Tracked, patch: Partial<SessionView>) {
  if (patch.state !== undefined) t.state = patch.state
  if ('teamId' in patch) t.team = !!patch.teamId
  if ('parentKey' in patch) t.child = !!patch.parentKey
  if (patch.tasks) t.tasks = patch.tasks.some(task => task.status === 'running')
  if ('subagents' in patch) t.children = hasLiveSubagents(patch)
  if ('outbox' in patch) t.queued = !patch.outbox?.paused && patch.outbox?.items.some(item => !item.issue)
}

type Deps = {
  isFocused: () => boolean // 창이 앞에 있고 포커스를 가졌는가. 그때는 화면에 이미 보이므로 알리지 않는다
  show: (notice: Notice) => void
  describe: (key: string) => { title: string; dir: string } | null // 알림 제목에 쓸 세션 이름과 폴더
  level?: () => NotifyLevel // 설정에서 고른 알림 수준. 없으면 모두 알린다
}

const BODY_LIMIT = 120
const ARG_KEYS = ['command', 'file_path', 'path', 'pattern', 'url', 'query', 'description', 'prompt', 'skill']

const oneLine = (text: string): string => {
  const line = redactDiagnostic(text).replace(/\s+/g, ' ').trim()
  return line.length > BODY_LIMIT ? `${line.slice(0, BODY_LIMIT - 1)}…` : line
}

export function requestBody(request: PendingRequest): string {
  if (request.kind === 'question') return oneLine(request.questions[0]?.question ?? '질문에 답해 주세요')
  const arg = ARG_KEYS.map((k) => request.input[k]).find((v) => typeof v === 'string')
  return oneLine(typeof arg === 'string' && arg.trim() ? `${request.toolName}: ${arg}` : request.toolName)
}

export class Notifier {
  private deps: Deps
  private sessions = new Map<string, Tracked>()
  private enabled = true

  constructor(deps: Deps) {
    this.deps = deps
  }

  // 앱을 끝낼 때 세션을 닫으면서 바뀌는 상태로 "완료" 알림이 뜨지 않게 끈다
  stop(): void {
    this.enabled = false
  }

  observe(e: WwgEvent): void {
    if (e.type === 'delta' || e.type === 'select' || e.type === 'schedules') return
    if (e.type === 'gone') {
      this.sessions.delete(e.key)
      return
    }
    if (e.type === 'opened') {
      // 화면이 열지 않은 세션(예약 실행)도 같은 기준으로 알린다
      const t = this.track(e.view.key)
      t.title = e.view.title
      updateWork(t, e.view)
      return
    }
    const t = this.track(e.key)
    if (e.type === 'ops') {
      for (const op of e.ops) {
        if (op.op !== 'add') continue
        const entry = op.entry
        if (entry.kind === 'user') {
          t.lastAnswer = null
          t.lastError = null
        } else if (entry.kind === 'assistant' && entry.text.trim()) t.lastAnswer = entry.text
        else if (entry.kind === 'error') t.lastError = entry.text
      }
      return
    }
    const { patch } = e
    const prev = t.state
    const wasBusy = busy(t)
    updateWork(t, patch)
    if (patch.teamResult && patch.teamResult.status !== 'canceled') {
      const ok = patch.teamResult.status === 'done'
      this.notify(e.key, ok ? 'done' : 'error', ok ? '자동 협업 완료' : '자동 협업 확인 필요', oneLine(patch.teamResult.text))
    }
    if (patch.title !== undefined) t.title = patch.title
    if (patch.pending) {
      const fresh = patch.pending.filter((r) => !t.pendingIds.has(r.id))
      t.pendingIds = new Set(patch.pending.map((r) => r.id))
      if (fresh.length) {
        const more = fresh.length > 1 ? ` 외 ${fresh.length - 1}건` : ''
        const label = fresh[0].kind === 'question' ? '질문' : '승인 요청'
        this.notify(e.key, 'request', label, requestBody(fresh[0]) + more)
      }
    }
    if (t.team || 'teamId' in patch) return
    if (t.state === 'error' && prev !== 'error') {
      this.notify(e.key, 'error', '오류', t.lastError ? oneLine(t.lastError) : '세션에서 오류가 났습니다')
    } else if (wasBusy && !busy(t) && t.state !== 'error' && !t.child) {
      if (t.lastError) this.notify(e.key, 'error', '오류', oneLine(t.lastError))
      else this.notify(e.key, 'done', '작업 완료', t.lastAnswer ? oneLine(t.lastAnswer) : '응답이 끝났습니다')
    }
  }

  private track(key: string): Tracked {
    let t = this.sessions.get(key)
    if (!t) {
      t = { state: null, title: null, pendingIds: new Set(), lastAnswer: null, lastError: null }
      this.sessions.set(key, t)
    }
    return t
  }

  private notify(key: string, kind: Notice['kind'], label: string, body: string): void {
    if (!this.enabled || this.deps.isFocused() || !notifies(this.deps.level?.() ?? 'all', kind)) return
    const info = this.deps.describe(key)
    const name = oneLine(this.sessions.get(key)?.title ?? info?.title ?? '세션')
    const folder = info ? basename(info.dir) : ''
    this.deps.show({ key, kind, title: `${label} · ${folder ? `${folder} / ` : ''}${name}`, body })
  }
}
