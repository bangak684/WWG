import { randomUUID } from 'node:crypto'
import type { getSessionMessages, listSessions, Options, Query, query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { applyOps, toOps } from '../shared/entries'
import { deriveState, summarize } from '../shared/summarize'
import { applyTaskMessage } from '../shared/tasks'
import type { Entry, EntryOp, GitInfo, ModelChoice, PermissionModeChoice, RequestAnswer, SessionMeta, SessionView, WwgEvent } from '../shared/types'
import { PendingRequests } from './permissions'
import { createQueue } from './queue'

export type Sdk = { query: typeof query; listSessions: typeof listSessions; getSessionMessages: typeof getSessionMessages }
export const NOT_LOGGED_IN_HINT = '터미널에서 `claude`를 실행해 로그인한 뒤 다시 시도하세요.'
export const NEW_SESSION_TITLE = '새 세션'
export const RECENT_EXTERNAL_MS = 120_000

export function isRecentExternal(lastModified: number, now: number): boolean {
  return now - lastModified < RECENT_EXTERNAL_MS
}

type Patch = Partial<Omit<SessionView, 'key' | 'entries'>>
type Run = { query: Query; queue: ReturnType<typeof createQueue<SDKUserMessage>>; pending: PendingRequests }
type Session = {
  view: SessionView
  run: Run | null // 실행 중인 SDK 프로세스. 첫 전송 때 띄운다
  sdkState: 'idle' | 'running' | 'requires_action' | null
  errored: boolean
  started: boolean // 이번 앱 실행에서 SDK를 띄운 적이 있는가
  startMode: PermissionModeChoice | null
  seq: number
  sawContext: boolean // 이번 차례에 context_usage를 받았는가
}

type Deps = {
  sdk: Sdk
  env: Record<string, string>
  emit: (e: WwgEvent) => void
  readGit: (dir: string) => Promise<GitInfo>
  claudePath?: string // 패키징된 앱에서만 넘긴다
  now?: () => number
}

const withHint = (text: string): string => (/not logged in|invalid api key|authentication/i.test(text) ? `${text}\n${NOT_LOGGED_IN_HINT}` : text)

export class SessionManager {
  private deps: Deps
  private sessions = new Map<string, Session>()
  private metas = new Map<string, SessionMeta>()
  private loading = new Map<string, Promise<SessionView>>()
  private gitTimers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(deps: Deps) {
    this.deps = deps
  }

  async list(dir: string): Promise<SessionMeta[]> {
    try {
      // 워크트리의 세션은 이 폴더를 cwd로 이어 할 수 없어서 뺀다
      const infos = await this.deps.sdk.listSessions({ dir, limit: 200, includeWorktrees: false })
      return infos.map((info) => {
        const meta = { sessionId: info.sessionId, dir, title: info.summary || info.firstPrompt || '(제목 없음)', lastModified: info.lastModified }
        this.metas.set(info.sessionId, meta)
        return meta
      })
    } catch {
      return []
    }
  }

  async open(dir: string, sessionId: string | null): Promise<SessionView> {
    if (sessionId === null) return this.create(`new:${randomUUID()}`, dir, null, NEW_SESSION_TITLE, [], await this.deps.readGit(dir), 0).view
    // 세션 하나에 화면 상태 하나, 실행 하나
    const existing = [...this.sessions.values()].find((s) => s.view.sessionId === sessionId)
    if (existing) return existing.view
    let loading = this.loading.get(sessionId)
    if (!loading) {
      loading = this.load(dir, sessionId).finally(() => this.loading.delete(sessionId))
      this.loading.set(sessionId, loading)
    }
    return loading
  }

  needsConfirm(key: string): boolean {
    const s = this.get(key)
    const meta = s.view.sessionId ? this.metas.get(s.view.sessionId) : undefined
    return !s.started && meta !== undefined && isRecentExternal(meta.lastModified, (this.deps.now ?? Date.now)())
  }

  async send(key: string, text: string): Promise<void> {
    const s = this.get(key)
    if (!text.trim()) return
    const entry: Entry = { kind: 'user', id: `local:${s.seq++}`, text }
    this.apply(s, [{ op: 'add', entry }], s.view.title === NEW_SESSION_TITLE ? { title: text.trim().slice(0, 60) } : {})
    const run = s.run ?? this.start(s)
    run.queue.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null })
    s.errored = false
    s.sdkState = 'running'
    this.sync(s)
  }

  async interrupt(key: string): Promise<void> {
    const run = this.get(key).run
    if (!run) return
    try {
      await run.query.interrupt()
    } finally {
      run.pending.cancelAll()
    }
  }

  answer(key: string, requestId: string, answer: RequestAnswer): void {
    this.get(key).run?.pending.answer(requestId, answer)
  }

  async models(key: string): Promise<ModelChoice[]> {
    const run = this.get(key).run
    if (!run) return []
    return (await run.query.supportedModels()).map((m) => ({ value: m.value, displayName: m.displayName, supportsAutoMode: m.supportsAutoMode === true }))
  }

  async setModel(key: string, model: string): Promise<void> {
    const s = this.get(key)
    if (!s.run) throw new Error('세션을 시작한 뒤에 바꿀 수 있습니다')
    await s.run.query.setModel(model)
    this.patch(s, { model })
  }

  async setPermissionMode(key: string, mode: PermissionModeChoice): Promise<void> {
    const s = this.get(key)
    if (s.run) await s.run.query.setPermissionMode(mode)
    s.startMode = mode // 오류 뒤에 다시 시작할 때도 고른 모드를 지킨다
    this.patch(s, { permissionMode: mode })
  }

  activeCount(): number {
    return [...this.sessions.values()].filter((s) => s.view.state === 'running' || s.view.state === 'requires_action').length
  }

  async closeAll(): Promise<void> {
    for (const timer of this.gitTimers.values()) clearTimeout(timer)
    this.gitTimers.clear()
    for (const s of this.sessions.values()) {
      const run = s.run
      if (!run) continue
      s.run = null
      s.sdkState = null
      run.pending.cancelAll()
      run.queue.end()
      run.query.close()
      this.sync(s)
    }
  }

  private get(key: string): Session {
    const s = this.sessions.get(key)
    if (!s) throw new Error('모르는 세션입니다')
    return s
  }

  private create(key: string, dir: string, sessionId: string | null, title: string, entries: Entry[], git: GitInfo, seq: number): Session {
    const view: SessionView = { key, sessionId, dir, title, state: 'idle', entries, streamingText: '', summary: summarize(entries), tasks: [], pending: [], git, model: null, permissionMode: null, contextPercent: null }
    const s: Session = { view, run: null, sdkState: null, errored: false, started: false, startMode: null, seq, sawContext: false }
    this.sessions.set(key, s)
    return s
  }

  private async load(dir: string, sessionId: string): Promise<SessionView> {
    const [messages, git] = await Promise.all([this.deps.sdk.getSessionMessages(sessionId, { dir }).catch(() => []), this.deps.readGit(dir)])
    const entries = applyOps([], messages.flatMap((m, i) => toOps(m, i)))
    const title = this.metas.get(sessionId)?.title ?? summarize(entries).goal?.slice(0, 60) ?? NEW_SESSION_TITLE
    return this.create(sessionId, dir, sessionId, title, entries, git, messages.length).view
  }

  private start(s: Session): Run {
    const queue = createQueue<SDKUserMessage>()
    const pending = new PendingRequests((list) => this.sync(s, { pending: list }))
    const options: Options = {
      cwd: s.view.dir,
      resume: s.view.sessionId ?? undefined,
      // 권한은 사용자의 Claude Code 설정을 그대로 따른다. settingSources를 넘기지 않으면 모든 설정을 읽는다
      env: { ...this.deps.env, CLAUDE_CODE_ENABLE_TODO_TOOLS: '1', CLAUDE_CODE_ENABLE_TASKS: '0', CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1' },
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      includePartialMessages: true,
      canUseTool: (name, input, o) => pending.ask(name, input, o),
    }
    if (s.startMode) options.permissionMode = s.startMode
    if (this.deps.claudePath) options.pathToClaudeCodeExecutable = this.deps.claudePath
    const run: Run = { query: this.deps.sdk.query({ prompt: queue.iterable, options }), queue, pending }
    s.run = run
    s.started = true
    void this.pump(s, run)
    return run
  }

  private async pump(s: Session, run: Run): Promise<void> {
    try {
      for await (const msg of run.query) {
        try {
          this.handle(s, run, msg)
        } catch (err) {
          console.error('WWG: 메시지 처리 실패', err) // 모양이 틀린 메시지 하나가 세션을 죽이지 않게 한다
        }
      }
    } catch (err) {
      if (s.run === run) {
        s.errored = true
        this.addError(s, err instanceof Error ? err.message : String(err))
      }
    } finally {
      const current = s.run === run // closeAll이 먼저 버렸으면 건드리지 않는다
      if (current) {
        s.run = null
        s.sdkState = null
      }
      run.queue.end()
      run.pending.cancelAll()
      if (current) this.sync(s, { streamingText: '' })
    }
  }

  private handle(s: Session, run: Run, msg: SDKMessage): void {
    switch (msg.type) {
      case 'system':
        if (msg.subtype === 'init') {
          this.patch(s, { sessionId: msg.session_id, model: msg.model, permissionMode: msg.permissionMode })
        } else if (msg.subtype === 'session_state_changed') {
          s.sdkState = msg.state
          this.sync(s)
        } else if (msg.subtype === 'task_started' || msg.subtype === 'background_tasks_changed' || msg.subtype === 'task_notification') {
          this.patch(s, { tasks: applyTaskMessage(s.view.tasks, msg) })
        }
        return
      case 'stream_event':
        if (msg.parent_tool_use_id === null && msg.event.type === 'content_block_delta' && msg.event.delta.type === 'text_delta') {
          s.view.streamingText += msg.event.delta.text
          this.deps.emit({ type: 'delta', key: s.view.key, text: msg.event.delta.text })
        }
        return
      case 'assistant':
      case 'user': {
        const ops = toOps(msg, s.seq++)
        // 하위 에이전트의 메시지는 본 대화의 스트리밍 글과 컨텍스트 사용량을 건드리지 않는다
        const main = msg.type === 'assistant' && msg.parent_tool_use_id === null
        const extra: Patch = main ? { streamingText: '' } : {}
        if (msg.type === 'assistant' && main && msg.context_usage) {
          extra.contextPercent = msg.context_usage.percentage
          s.sawContext = true
        }
        this.apply(s, ops, extra)
        if (ops.some((o) => o.op === 'result')) this.refreshGit(s.view.dir)
        return
      }
      case 'result':
        this.refreshGit(s.view.dir)
        if (!s.sawContext) {
          void run.query.getContextUsage().then(
            (usage) => { if (s.run === run) this.patch(s, { contextPercent: usage.percentage }) },
            () => {},
          )
        }
        s.sawContext = false
        if (msg.is_error) this.addError(s, msg.subtype === 'success' ? msg.result : msg.errors.join('\n') || msg.subtype)
        return
    }
  }

  private addError(s: Session, text: string): void {
    this.apply(s, [{ op: 'add', entry: { kind: 'error', id: `local:${s.seq++}`, text: withHint(text || '알 수 없는 오류') } }])
  }

  // 대화 항목을 반영하고, 요약과 함께 알린다
  private apply(s: Session, ops: EntryOp[], extra: Patch = {}): void {
    let patch = extra
    if (ops.length) {
      s.view.entries = applyOps(s.view.entries, ops)
      this.deps.emit({ type: 'ops', key: s.view.key, ops })
      patch = { ...extra, summary: summarize(s.view.entries) }
    }
    if (Object.keys(patch).length) this.patch(s, patch)
  }

  private sync(s: Session, patch: Patch = {}): void {
    const state = deriveState({ sdkState: s.sdkState, pendingCount: (patch.pending ?? s.view.pending).length, errored: s.errored })
    this.patch(s, { ...patch, state })
  }

  private patch(s: Session, patch: Patch): void {
    Object.assign(s.view, patch)
    this.deps.emit({ type: 'patch', key: s.view.key, patch })
  }

  // 같은 폴더의 세션이 함께 쓴다. 도구가 연달아 끝날 때 git을 한 번만 읽는다
  private refreshGit(dir: string): void {
    clearTimeout(this.gitTimers.get(dir))
    this.gitTimers.set(dir, setTimeout(() => {
      this.gitTimers.delete(dir)
      void this.deps.readGit(dir).then((git) => {
        for (const s of this.sessions.values()) if (s.view.dir === dir) this.patch(s, { git })
      })
    }, 300))
  }
}
