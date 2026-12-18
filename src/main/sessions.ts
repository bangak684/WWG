import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isDeepStrictEqual } from 'node:util'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { EffortLevel, Options, Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { findModel } from '../shared/models'
import type { ImageInput } from '../shared/attachments'
import { acpDraft, draftsFromSuggestions, matchesAcp, ruleLabel, ruleString, type RuleDraft } from '../shared/allowRules'
import { contextReading, EMPTY_CONTEXT, type ContextSample } from '../shared/context-window'
import { compactNote, compactReason, idleLong, type CompactReason, type CompactSettings } from '../shared/compaction'
import { applyOps, toOps, type RawMessage } from '../shared/entries'
import { deriveState, summarize } from '../shared/summarize'
import { createPictureStore, readPicture, signature, stagePictures } from './pictures'
import { previewRead, thumbnail } from './thumbnail'
import { withLibrary } from './acp'
import { acceptsEffort, Followups, type Backup, type Followup } from './followups'
import type { FollowupAction } from '../shared/types'
import { branchFrom, contextOf, type Branch } from './branch'
import { capture, difference, restoreFiles, type Capture } from './checkpoints'
import { discardUndone, linked, pointFor, remember, type Book, type TurnRef, type TurnStore } from './turns'
import type { Stage } from '../shared/desk'
import { working } from './awake'
import { applyTaskMessage } from '../shared/tasks'
import type { TurnTokens } from '../shared/turn-tokens'
import { usageOfResult, usageDelta, type Usage } from '../shared/usage'
import { LOGIN_PROVIDER } from '../shared/providers'
import { CLAUDE, PAUSED_MESSAGE, pausedModel, type EffortChoice, type Entry, type EntryOp, type GitInfo, type ModelChoice, type OpenOptions, type PermissionModeChoice, type RequestAnswer, type SessionMeta, type SessionView, type WorktreeRef, type WwgEvent } from '../shared/types'
import { createRuleStore, type RuleStore } from './allow-rules'
import { PendingRequests, type Always, type AlwaysPolicy } from './permissions'
import type { ProviderStore } from './providers'
import type { UsageStore } from './usage'
import { late } from './limits'
import { createQueue } from './queue'
import { isEffort } from './validate'
import { isExpired, type Archived } from '../shared/archive'
import type { ArchiveStore } from './archive'
import type { WorktreeRecord } from './worktrees'

// 세션 관리가 실제로 쓰는 만큼만 적는다. Claude SDK가 그대로 맞고, ACP 에이전트는 acp.ts의 어댑터가 이 모양을 만든다
export type AgentRun = AsyncIterable<SDKMessage> & Pick<Query, 'interrupt' | 'supportedModels' | 'setModel' | 'setPermissionMode' | 'close'> & Partial<Pick<Query, 'applyFlagSettings' | 'rewindFiles'>> & {
  getContextUsage(): Promise<ContextSample & { percentage: number; totalTokens: number }>
  acpEffort?(): { current: string | null; choices: EffortChoice[] } | null
  setEffort?(value: string | null): Promise<void>
}
export type Sdk = {
  query: (params: { prompt: AsyncIterable<SDKUserMessage>; options: Options; acpEffort?: string; onContext?: (usage: ContextSample) => void; onUsage?: (sample: TurnTokens, interim?: boolean) => void; delegated?: boolean; compact?: () => CompactSettings; pauseClaude?: boolean }) => AgentRun
  listSessions: (options: { dir: string; limit: number; includeWorktrees: boolean }) => Promise<Array<{ sessionId: string; summary?: string; firstPrompt?: string; subagent?: boolean; lastModified: number }>>
  getSessionMessages: (sessionId: string, options: { dir: string }) => Promise<RawMessage[]>
  forkSession?: (sessionId: string, options: { dir: string; upToMessageId: string; title: string }) => Promise<{ sessionId: string }> // Claude만
  renameSession?: (sessionId: string, title: string, options: { dir: string }) => Promise<void>
  deleteSession?: (sessionId: string, options: { dir: string }) => Promise<void> // 그 컴퓨터에 있는 기록 파일을 지운다
}
export const NOT_LOGGED_IN_HINT = '터미널에서 `claude`를 실행해 로그인한 뒤 다시 시도하세요.'
export const PROVIDER_HINT = '설정의 사용 CLI에서 키, 주소, 지역을 확인한 뒤 다시 시도하세요.'

const toChoices = (models: Awaited<ReturnType<Query['supportedModels']>>): ModelChoice[] => models.map((m) => ({
  value: m.value, displayName: m.displayName, supportsAutoMode: m.supportsAutoMode === true,
  ...(m.resolvedModel && { resolvedModel: m.resolvedModel }),
  ...(m.supportsEffort && m.supportedEffortLevels && { effortChoices: m.supportedEffortLevels.map((value) => ({ value, displayName: value })) }),
}))

function effortChoices(s: Session, model = s.view.model): EffortChoice[] {
  if (s.view.agent !== CLAUDE) return s.run?.query.acpEffort?.()?.choices ?? []
  return findModel(s.models, model ?? 'default')?.effortChoices ?? []
}
// ACP는 session/new 응답을 받아야 목록이 채워진다.
async function acpModels(query: AgentRun) {
  for await (const msg of query) {
    if (msg.type === 'system' && msg.subtype === 'init') return query.supportedModels()
  }
  throw new Error('모델 목록을 받기 전에 CLI가 종료되었습니다.')
}

export const NEW_SESSION_TITLE = '새 세션'
export const RECENT_EXTERNAL_MS = 120_000
export const CLAUDE_ONLY = 'Claude 세션에서만 할 수 있습니다.'
export const REWIND_BUSY = '실행 중에는 되돌릴 수 없습니다. 먼저 중단하거나 끝나기를 기다리세요.'
export const NO_CHECKPOINT = '이 글에는 파일 체크포인트가 없어 되돌릴 수 없습니다. 이 세션에서 WWG로 보낸 글만 되돌릴 수 있습니다.'
// SDK가 준 까닭(영어)은 괄호 안에 그대로 붙인다
const noCheckpoint = (reason?: string) => (reason ? `${NO_CHECKPOINT} (${reason})` : NO_CHECKPOINT)
export const NOT_SAVED_YET = '아직 기록에 없는 글입니다. 차례가 끝난 뒤 다시 시도하세요.'
export const SESSION_BUSY = '실행 중인 세션입니다. 먼저 중단하거나 끝나기를 기다리세요.'
export const REVOKE_PARTIAL = '규칙은 지웠지만 실행 중인 세션 일부에는 아직 남아 있습니다. 그 세션을 중단하고 다시 보내면 사라집니다.'

export function isRecentExternal(lastModified: number, now: number): boolean {
  return now - lastModified < RECENT_EXTERNAL_MS
}

// 부모와 그 안의 프로젝트를 따로 열었을 때도 파일 복원과 새 요청이 겹치지 않게 한다.
function overlapping(a: string, b: string) {
  const folder = (dir: string) => {
    const name = resolve(dir).normalize('NFD') + sep
    return process.platform === 'darwin' ? name.toLowerCase() : name
  }
  const left = folder(a), right = folder(b)
  return left.startsWith(right) || right.startsWith(left)
}

type Patch = Partial<Omit<SessionView, 'key' | 'entries'>>
// replaying: ACP 에이전트는 이어 할 때 session/load로 지난 대화를 처음부터 다시 보낸다. 이미 화면에 있는 대화면 init이 올 때까지 버린다
// fresh: 이어 하기가 아니라 새로 시작한 실행. 사용량의 첫 누적값을 그대로 세도 되는지 가른다
// owed: 보냈지만 아직 결과가 오지 않은 글의 수
type Run = { query: AgentRun; queue: ReturnType<typeof createQueue<SDKUserMessage>>; pending: PendingRequests; replaying: boolean; fresh: boolean; owed: number; acpBase?: Usage; initialModel?: Promise<string | null>; onInit?: (model: string | null) => void }
type Session = {
  outbox: Followups
  branch?: Branch
  restored?: Book
  fallback?: boolean
  snapshot?: { id: string; before?: Capture; reason?: string }
  preparing?: { canceled: boolean }
  saving?: boolean
  view: SessionView
  attachments?: Array<() => void>
  run: Run | null // 실행 중인 SDK 프로세스. Claude는 첫 전송 때, ACP 에이전트의 지난 세션은 열 때 띄운다
  sdkState: 'idle' | 'running' | 'requires_action' | null
  errored: boolean
  started: boolean // 이번 앱 실행에서 SDK를 띄운 적이 있는가
  startMode: PermissionModeChoice | null
  startModel: string | null // 프로세스가 없을 때 고른 모델. 다음에 띄울 때 그 모델로 시작한다
  models: ModelChoice[]
  startEffort: string | null
  seq: number
  sawContext: boolean // 이번 차례에 context_usage를 받았는가
  lastTurnAt: number | null // 이번 앱 실행에서 마지막 차례가 끝난 때. 쉰 시간을 잰다
  compacting: CompactReason | null // 보내 둔 자동 압축. 끝나기 전에는 또 보내지 않는다
  compactFloor: number | null // 마지막 압축 직후의 길이
  autoClose: boolean // 예약처럼 WWG가 스스로 보낸 글이다. 일이 끝나면 프로세스를 닫는다
}

// 새 실행마다 라이브러리 요약과 도구를 받는다. Claude는 시스템 프롬프트 뒤에 붙이고, ACP 에이전트는 첫 글 앞에 붙인다
export type LibraryOptions = { append?: string; mcpServers?: Options['mcpServers']; allowedTools?: string[] }

type Deps = {
  turns?: TurnStore
  fileCheckpoints?: () => boolean
  cancelTeam?: (id: string) => Promise<void> | undefined
  turnEnded?: (key: string, error?: string) => void
  sdk: Sdk
  pauseClaude?: boolean
  maintaining?: (id: string) => boolean
  backupFollowup?: Backup
  library?: (agent: string) => LibraryOptions
  agents?: Record<string, Sdk> // id별 ACP 에이전트
  env: Record<string, string>
  emit: (e: WwgEvent) => void
  readGit: (dir: string) => Promise<GitInfo>
  rules?: RuleStore // "항상 허용" 규칙. 없으면 메모리에만 둔다
  claudePath?: string // 패키징된 앱에서만 넘긴다
  providers?: Pick<ProviderStore, 'forSession' | 'remember' | 'has' | 'kind' | 'env' | 'redact'> // 없으면 모든 Claude 세션이 셸 환경 그대로 뜬다
  worktrees?: { list: (workspace: string) => WorktreeRecord[]; create: (workspace: string) => Promise<WorktreeRecord> }
  // Claude 세션에 붙이는 하위 에이전트 도구. ask는 이 세션의 권한 카드로 묻는다
  subagents?: (ctx: { dir: string; env: Record<string, string>; ask: PendingRequests['ask'] }) => Pick<LibraryOptions, 'append' | 'mcpServers'>
  dshMeter?: (id: string) => Promise<{total: Usage | null; last?: Usage}>
  usage?: Pick<UsageStore, 'record' | 'of'> // 없으면 세션 요약에만 보이고 합계는 쌓지 않는다
  compact?: () => CompactSettings // 자동 압축 설정. 없으면 압축하지 않는다
  archive?: ArchiveStore // 보관한 세션. 없으면 보관할 수 없다
  now?: () => number
}

const AUTH_ERROR = /not logged in|invalid api key|authentication|unauthorized|credentials/i

export class SessionManager {
  private pictures = createPictureStore()
  private restoring = new Set<string>()
  private deps: Deps
  private sessions = new Map<string, Session>()
  private metas = new Map<string, SessionMeta>()
  private loading = new Map<string, Promise<SessionView>>()
  private gitTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private rules: RuleStore

  constructor(deps: Deps) {
    this.deps = deps
    this.rules = deps.rules ?? createRuleStore()
  }

  private checkAgent(id: string, model?: string | null) {
    if (this.deps.maintaining?.(id)) throw new Error('CLI 관리가 진행 중입니다. 완료 후 다시 시도하세요.')
    if (this.deps.pauseClaude && (id === CLAUDE || (model && pausedModel(model)))) throw new Error(PAUSED_MESSAGE)
  }

  async list(dir: string): Promise<SessionMeta[]> {
    // WWG가 만든 워크트리의 세션은 그 워크트리 폴더를 cwd로 이어 하므로 따로 읽어 이 작업공간 아래에 묶는다
    const places: Array<{ cwd: string; worktree?: WorktreeRef }> = [{ cwd: dir }, ...(this.deps.worktrees?.list(dir) ?? []).map((r) => ({ cwd: r.cwd, worktree: { path: r.path, branch: r.branch } }))]
    const agents = [CLAUDE, ...Object.keys(this.deps.agents ?? {})]
    const lists = await Promise.all(
      places.flatMap(({ cwd, worktree }) => agents.map(async (agent): Promise<SessionMeta[]> => {
        try {
          // 다른 도구가 만든 워크트리의 세션은 이 폴더를 cwd로 이어 할 수 없어서 뺀다
          const infos = await this.sdkOf(agent).listSessions({ dir: cwd, limit: 200, includeWorktrees: false })
          return infos.map((info) => ({ sessionId: info.sessionId, dir: cwd, title: info.summary || info.firstPrompt || '(제목 없음)', lastModified: info.lastModified, agent, ...(info.subagent === true ? { subagent: true } : {}), ...(worktree ? { worktree } : {}) }))
        } catch {
          return []
        }
      })),
    )
    // 에이전트가 하나뿐이면 SDK가 준 순서 그대로다
    // 보관한 세션은 목록에 내지 않는다
    const metas = (lists.length === 1 ? lists[0] : lists.flat().sort((a, b) => b.lastModified - a.lastModified)).filter((m) => !this.deps.archive?.has(m.sessionId))
    for (const meta of metas) this.metas.set(meta.sessionId, meta)
    return metas
  }

  // 목록에서 본 적이 있는 세션인가. ACP 에이전트의 세션 id는 모양이 제각각이라 이것으로 확인한다
  knows(sessionId: string): boolean {
    return this.metas.has(sessionId)
  }

  // agent는 새 세션에만 쓴다. 지난 세션의 에이전트는 목록이 안다
  async open(dir: string, sessionId: string | null, agent: string = CLAUDE, options: OpenOptions & { delegated?: boolean } = {}): Promise<SessionView> {
    if (sessionId === null) {
      this.checkAgent(agent)
      this.sdkOf(agent)
      if (options.worktreeOf) {
        const from = this.sessions.get(options.worktreeOf)?.view
        if (!from?.worktree || from.workspace !== dir) throw new Error('잘못된 요청')
        return this.create(`new:${randomUUID()}`, from.dir, null, NEW_SESSION_TITLE, [], await this.deps.readGit(from.dir), 0, agent, { workspace: dir, worktree: from.worktree }, options.delegated).view
      }
      if (!options.worktree) return this.create(`new:${randomUUID()}`, dir, null, NEW_SESSION_TITLE, [], await this.deps.readGit(dir), 0, agent, undefined, options.delegated).view
      if (!this.deps.worktrees) throw new Error('워크트리를 쓸 수 없습니다')
      const rec = await this.deps.worktrees.create(dir)
      const worktree = { path: rec.path, branch: rec.branch }
      return this.create(`new:${randomUUID()}`, rec.cwd, null, NEW_SESSION_TITLE, [], await this.deps.readGit(rec.cwd), 0, agent, { workspace: dir, worktree }, options.delegated).view
    }
    // 세션 하나에 화면 상태 하나, 실행 하나
    const existing = [...this.sessions.values()].find((s) => s.view.sessionId === sessionId)
    if (existing) return existing.view
    let loading = this.loading.get(sessionId)
    if (!loading) {
      loading = this.load(dir, sessionId, this.metas.get(sessionId)).finally(() => this.loading.delete(sessionId))
      this.loading.set(sessionId, loading)
    }
    return loading
  }

  // 세션의 폴더. diff처럼 화면이 세션 키로 묻는 조회가 쓴다
  dirOf(key: string): string {
    return this.get(key).view.dir
  }

  async picture(key: string, ref: string, confirm?: (path: string) => Promise<boolean>, preview = false) {
    const load = async () => {
      const dir = this.dirOf(key)
      if (!ref.startsWith('attachment:')) return readPicture(dir, ref, confirm, preview)
      const result = this.pictures.get(key, ref)
      if (!preview || !('data' in result)) return result
      const bytes = Buffer.from(result.data.slice(result.data.indexOf(',') + 1), 'base64')
      return signature(bytes) ? thumbnail(bytes) : { problem: 'format' as const }
    }
    return preview ? previewRead(load) : load()
  }

  needsConfirm(key: string): boolean {
    const s = this.get(key)
    const meta = s.view.sessionId ? this.metas.get(s.view.sessionId) : undefined
    return !s.started && meta !== undefined && isRecentExternal(meta.lastModified, (this.deps.now ?? Date.now)())
  }

  teamView(key: string) {
    const s = this.get(key)
    if (this.isRestoring(s.view.dir) || this.isActive(key) || s.view.pending.length || s.run?.owed || s.view.tasks.some(t => t.status === 'running')) throw new Error(SESSION_BUSY)
    if (this.needsConfirm(key)) throw new Error('다른 곳에서 실행 중일 수 있습니다. 상태를 확인하고 메인 대화에서 이어서 작업하세요.')
    this.checkAgent(s.view.agent, s.view.model)
    return s.view
  }

  holdForTeam(key: string, id: string) {
    this.teamView(key)
    this.patch(this.get(key), { teamId: id, teamResult: undefined })
  }

  async releaseTeam(id: string, lateKey?: string, result?: SessionView['teamResult']) {
    const group = [...this.sessions.values()].filter(s => lateKey ? s.view.key === lateKey && (!s.view.teamId || s.view.teamId === id) : s.view.teamId === id)
    const unfinished = group.some(s => s.run?.owed || s.preparing)
    for (const s of group) {
      if (lateKey && s.view.subagent && !s.view.entries.length) { this.drop(s); continue }
      if (!s.view.subagent && s.snapshot && !s.preparing) {
        if (unfinished) s.snapshot.reason = '중단된 협업의 파일 상태를 확인할 수 없습니다.'
        await this.saveTurn(s)
      }
      if (s.view.subagent || (unfinished && s.run?.owed)) this.park(s)
      this.sync(s, { teamId: undefined, ...(!s.view.subagent && result && { teamResult: result }) })
    }
  }

  // auto: 사용자가 아니라 WWG가 스스로 보내는 글(예약 실행). 그 일이 끝나면 프로세스를 닫는다. 사용자가 이어서 보내면 풀린다
  async send(key: string, text: string, images: ImageInput[] = [], auto = false,
    team?: { id: string; stage: Stage; instructions: string }, effort?: string | null): Promise<void> {
    const s = this.get(key)
    this.checkAgent(s.view.agent, s.view.model)
    if (!team && !auto && s.view.agent !== CLAUDE && !s.view.teamId && (text.trim() || images.length)) {
      if (this.isRestoring(s.view.dir)) throw new Error('파일 복원을 마친 뒤 보내세요.')
      if (effort !== undefined && !acceptsEffort(s.view, effort)) throw new Error('지원하지 않는 추론 강도입니다.')
      if (s.outbox.items.length || s.outbox.delivering || s.saving || s.preparing || s.run?.owed ||
        s.sdkState === 'running' || s.sdkState === 'requires_action' || s.view.pending.length) {
        const item = s.outbox.add(s.view, text, images, effort)
        if (item.record) void s.outbox.backup(item).then(() => {
          if (this.sessions.get(s.view.key) === s && s.outbox.items.includes(item)) this.queueState(s)
        })
        this.queueState(s)
        this.advance(s)
        return
      }
      if (effort !== undefined && effort !== s.view.effort) await this.setEffort(key, effort)
    }
    await this.sendNow(s, text, images, auto, team)
  }

  private queueState(s: Session) {
    this.patch(s, { outbox: s.outbox.snapshot() })
  }

  async followup(key: string, id: string, action: FollowupAction) {
    const s = this.get(key)
    const q = s.outbox
    const item = q.find(id)
    if (action === 'retry') {
      await q.backup(item, true)
      if (this.sessions.get(key) === s) this.queueState(s)
      return null
    }
    if (action === 'remove' || action === 'edit') {
      if (action === 'edit' && item.images.length) throw new Error('이미지가 포함된 대기 메시지는 취소 후 다시 첨부하세요.')
      q.remove(item)
      this.queueState(s)
      return action === 'edit' ? { text: item.text, effort: item.effort } : null
    }
    if (q.delivering || q.interrupting) throw new Error('다음 메시지 전송을 준비하고 있습니다.')
    if (action === 'pause') q.stop('자동 전송을 잠시 멈췄습니다.')
    else if (action === 'resume') q.paused = undefined
    else if (action === 'now') {
      const run = s.run
      if (!run || run.owed !== 1 || s.saving || s.preparing || s.view.pending.length || s.view.state !== 'running') {
        throw new Error('현재 응답이 바뀌었습니다. 대기 메시지를 확인하세요.')
      }
      q.items.splice(q.items.indexOf(item), 1)
      q.items.unshift(item)
      q.paused = undefined
      q.interrupting = id
      this.queueState(s)
      try { await run.query.interrupt() }
      catch (err) {
        if (q.interrupting === id) q.stop('현재 응답을 중단하지 못했습니다.')
        this.queueState(s)
        throw err
      }
      return null
    } else throw new Error('잘못된 요청')
    this.queueState(s)
    this.advance(s)
    return null
  }

  // CLI가 이전 결과와 idle을 모두 보낸 뒤에만 다음 요청의 강도를 바꾼다.
  private advance(s: Session) {
    const q = s.outbox
    const next = q.items[0]
    if (!next || q.paused || q.delivering || s.run?.owed || s.saving || s.preparing || s.view.teamId ||
        s.view.pending.length || s.sdkState === 'requires_action' || s.sdkState === 'running' || this.isRestoring(s.view.dir)) return
    q.interrupting = undefined
    q.delivering = next.id
    s.autoClose = false
    this.sync(s, { outbox: q.snapshot() })
    void this.deliver(s, next).then(() => q.remove(next), err => {
      q.stop(err instanceof Error ? err.message : '추가 메시지 전송을 준비하지 못했습니다.')
    }).finally(() => {
      q.delivering = undefined
      if (this.sessions.get(s.view.key) !== s) return
      this.sync(s, { outbox: q.snapshot() })
      this.advance(s)
    })
  }

  private async deliver(s: Session, item: Followup) {
    const run = s.run ?? this.start(s)
    if (run.initialModel) await late(run.initialModel)
    if (s.run !== run || s.outbox.paused) throw new Error('전송을 중단했습니다. 대기 메시지를 확인하세요.')
    if (item.model && s.view.model !== item.model) throw new Error('모델이 바뀌었습니다. 메시지를 꺼내 다시 보내세요.')
    if (!acceptsEffort(s.view, item.effort)) throw new Error('선택한 추론 강도를 다시 확인하세요.')
    if (s.view.effort !== item.effort) await this.setEffort(s.view.key, item.effort)
    if (s.run !== run || s.outbox.paused) throw new Error('메시지 전송을 중단했습니다.')
    if (item.effort && s.view.effort !== item.effort) throw new Error('CLI가 선택한 추론 강도를 적용하지 않았습니다.')
    await this.sendNow(s, item.text, item.images, false)
  }

  private async sendNow(s: Session, text: string, images: ImageInput[], auto: boolean,
    team?: { id: string; stage: Stage; instructions: string }) {
    const key = s.view.key
    this.checkAgent(s.view.agent, s.view.model)
    if (this.isRestoring(s.view.dir)) throw new Error('파일 복원을 마친 뒤 보내세요.')
    if (s.preparing || s.saving) throw new Error('파일 변경을 확인 중입니다. 잠시 뒤 다시 보내세요.')
    if (s.view.teamId !== team?.id) throw new Error('자동 협업이 끝난 후 대화를 이어 가세요.')
    if (!text.trim() && !images.length && !team) return
    let filePrompt: string | undefined
    if (images.length && s.view.agent !== CLAUDE) {
      // 아직 연결 중이거나 쉬고 있던 CLI라면 이번 프로세스의 초기화가 끝나야 지원 여부를 안다.
      const target = s.run ?? this.start(s)
      if (target.initialModel) await late(target.initialModel)
      const changed = () => s.run !== target || this.sessions.get(key) !== s
      const retry = '세션이 바뀌었습니다. 첨부 이미지를 확인하고 다시 보내세요.'
      if (changed()) throw new Error(retry)
      this.checkAgent(s.view.agent, s.view.model)
      if (!s.view.imageInput) {
        const staged = await stagePictures(images)
        if (changed()) {
          staged.discard()
          throw new Error(retry)
        }
        s.attachments ??= []
        s.attachments.push(staged.discard)
        filePrompt = [text.trimEnd(), ...staged.paths.map(path => '첨부 이미지 파일 ' + path)].filter(Boolean).join('\n\n')
      }
    }
    if (this.isRestoring(s.view.dir) || s.preparing || s.saving || s.view.teamId !== team?.id) throw new Error(SESSION_BUSY)
    if (s.outbox.delivering && s.outbox.paused) throw new Error('메시지 전송을 중단했습니다.')
    s.autoClose = auto
    // 기록에 같은 uuid로 남아서 되돌리기와 갈라내기가 이 글을 가리킬 수 있다
    const uuid = randomUUID()
    const previews = images.map((img) => this.pictures.keep(key, 'data:' + img.mediaType + ';base64,' + img.data))
    const entry: Entry = team?.stage === 'report' ? { kind: 'note', id: uuid, text: '자동 협업 · 결과 정리' }
      : { kind: 'user', id: uuid, text, ...(images.length ? { images: images.length, previews } : {}) }
    this.apply(s, [{ op: 'add', entry }], s.view.title === NEW_SESSION_TITLE ? { title: text.trim().slice(0, 60) || '이미지' } : {})
    let run = s.run
    if (!run) {
      try {
        run = this.start(s)
      } catch (err) {
        // 프로바이더의 키가 없는 경우처럼 띄우기 전에 실패하면 오류만 보이고 다음 전송에서 다시 시도한다
        s.errored = true
        this.addError(s, err instanceof Error ? err.message : String(err))
        this.sync(s)
        return
      }
    }
    // 새 세션 제목과 복원된 사용자 메시지에는 내부 인계 지시를 노출하지 않는다.
    const sent = team ? withLibrary(team.instructions.replaceAll('<wwg-library>', '〈wwg-library〉').replaceAll('</wwg-library>', '〈/wwg-library〉'), text) : text
    const content = filePrompt ?? (images.length
      ? [...images.map((i) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: i.mediaType as 'image/png', data: i.data } })), ...(text.trim() ? [{ type: 'text' as const, text }] : [])]
      : sent)
    s.errored = false
    s.sdkState = 'running'
    this.sync(s, { turnId: uuid, turnUsage: null, turnUsageInterim: false, turnStartedAt: (this.deps.now ?? Date.now)() })
    if (this.deps.turns && s.view.agent !== CLAUDE) {
      this.markConcurrent(s)
      if (!auto && !s.view.subagent && (!team || team.stage === 'plan')) {
        if (!run.owed) {
          const gate = s.preparing = { canceled: false }
          await this.startSnapshot(s, uuid)
          s.preparing = undefined
          if (gate.canceled || s.run !== run || s.view.teamId !== team?.id) {
            s.snapshot = undefined
            if (s.run === run) {
              this.note(s, '전송 전에 작업을 중단했습니다.')
              s.sdkState = 'idle'
              this.sync(s)
            }
            throw new Error('메시지를 보내기 전에 작업이 중단되었습니다.')
          }
        } else if (s.snapshot) s.snapshot.reason = '여러 질문이 한꺼번에 대기하여 변경 범위를 구분할 수 없습니다.'
      }
    }
    const reason = await this.shouldCompact(s, run)
    if (s.run !== run) throw new Error('전송 중에 CLI가 종료되었습니다. 다시 보내세요.')
    if (reason && !s.compacting) {
      s.compacting = reason
      run.owed++
      run.queue.push({ type: 'user', message: { role: 'user', content: '/compact' }, parent_tool_use_id: null })
    }
    run.owed++
    run.queue.push({ type: 'user', uuid, message: { role: 'user', content }, parent_tool_use_id: null })
  }

  private reference(s: Session): TurnRef | null {
    const { sessionId, agent, dir } = s.view
    return sessionId && agent !== CLAUDE ? { sessionId, agent, dir } : null
  }

  private isRestoring(dir: string) {
    return [...this.restoring].some(root => overlapping(root, dir))
  }

  private otherWork(s: Session) {
    return [...this.sessions.values()].filter(other => other !== s && overlapping(other.view.dir, s.view.dir) &&
      (!s.view.teamId || s.view.teamId !== other.view.teamId) &&
      (this.isActive(other.view.key) || other.run?.owed || other.view.tasks.some(t => t.status === 'running')))
  }

  private markConcurrent(s: Session) {
    for (const other of this.otherWork(s)) {
      if (other.snapshot) other.snapshot.reason = '같은 폴더의 다른 작업과 변경 범위가 겹쳤습니다.'
    }
  }

  private async startSnapshot(s: Session, id: string) {
    const snapshot: NonNullable<Session['snapshot']> = { id }
    s.snapshot = snapshot
    try {
      if (this.deps.fileCheckpoints?.() === false) snapshot.reason = '설정에서 파일 복원 지점 기록을 껐습니다.'
      else if (this.otherWork(s).length) snapshot.reason = '같은 폴더에 다른 작업이 실행 중입니다.'
      else if (!await this.deps.turns?.available()) snapshot.reason = '복원 기록을 저장하려면 키체인의 접근을 허용하세요.'
      else snapshot.before = await capture(s.view.dir)
    } catch (err) {
      snapshot.reason = err instanceof Error ? err.message : '파일 상태를 확인하지 못했습니다.'
    }
  }

  // 저장 오류로 응답 자체가 사라지거나 대기 중인 협업이 멈추지 않게 한다.
  private async saveTurn(s: Session) {
    const ref = this.reference(s)
    const store = this.deps.turns
    const snap = s.snapshot
    if (!ref || !store || (!snap && !s.branch && !s.fallback)) { s.snapshot = undefined; return }
    s.saving = true
    try {
      const book = await store.read(ref)
      let point
      if (snap) {
        let data
        try {
          if (!snap.reason && snap.before) data = difference(snap.before, await capture(ref.dir))
        } catch (err) { snap.reason = err instanceof Error ? err.message : '변경 범위를 확인하지 못했습니다.' }
        point = pointFor(s.view, snap.id, snap.reason ? undefined : data, snap.reason)
        snap.before = undefined
      }
      remember(book, s.view, !!s.fallback, s.branch, point)
      await store.write(ref, book)
      this.patch(s, { checkpoints: linked(s.view, book).marks })
    } catch {
      this.note(s, '이 차례의 복원 기록을 저장하지 못했습니다. 키체인 접근과 여유 공간을 확인하세요.')
    } finally {
      s.snapshot = undefined
      s.saving = false
    }
  }

  private async rewindLocal(s: Session, entryId: string, ask: (message: string, more?: boolean) => Promise<boolean>) {
    const store = this.deps.turns
    const ref = this.reference(s)
    if (!store || !ref || s.view.subagent) throw new Error(NO_CHECKPOINT)
    if (this.isActive(s.view.key) || this.otherWork(s).length || s.run?.owed || s.view.tasks.some(t => t.status === 'running')) throw new Error(REWIND_BUSY)
    this.restoring.add(ref.dir)
    try {
      const book = await store.read(ref)
      const { marks, match } = linked(s.view, book)
      const index = match.get(entryId)
      const mark = marks.find(m => m.id === entryId)
      if (index === undefined || !mark) throw new Error(NO_CHECKPOINT)
      if (mark.reason) throw new Error(mark.reason)
      const target = book.points[index].id
      const previous = { ...book, points: [...book.points] }
      let protectedUndo = false
      if (!mark.undo) discardUndone(book)
      const points = mark.undo ? [book.undo!.data] : book.points.slice(index).map(point => point.data!)
      if (!points.length || points.some(p => !p)) throw new Error(NO_CHECKPOINT)
      const result = await restoreFiles(ref.dir, points, async (message, more) => {
        if (!await ask(message, more)) return false
        if (this.sessions.get(s.view.key) !== s || s.run?.owed || s.view.sessionId !== ref.sessionId) throw new Error(REWIND_BUSY)
        return true
      }, mark.undo, mark.undo ? undefined : async data => {
        // 쓰기 전에 취소할 수 있는 사본부터 확보한다. 저장 공간이 부족하면 원본은 그대로 둔다.
        try {
          await store.write(ref, { ...book, undo: { target, data } })
          protectedUndo = true
        }
        catch { throw new Error('취소용 사본을 저장하지 못해 파일을 변경하지 않았습니다. 키체인과 여유 공간을 확인하세요.') }
      })
      if (!result) return null
      // 사본을 저장한 직후 첫 파일을 다른 편집기가 바꾼 경우 취소 대상이 생긴 것처럼 표시하지 않는다.
      if (!result.inverse && protectedUndo) {
        try {
          await store.write(ref, previous)
          this.patch(s, { checkpoints: linked(s.view, previous).marks })
        } catch {
          this.patch(s, { checkpoints: [] })
          return result.message + ' 복원 기록을 다시 저장하지 못했습니다. 파일을 직접 확인하세요.'
        }
      }
      if (result.inverse) {
        this.refreshGit(ref.dir)
        if (mark.undo) delete book.undo
        else book.undo = { target, data: result.inverse }
        try {
          if (mark.undo || result.inverse.skipped) await store.write(ref, book)
          this.patch(s, { checkpoints: linked(s.view, book).marks })
        } catch {
          this.patch(s, { checkpoints: [] })
          return result.message + ' 변경 결과를 저장하지 못해 되돌리기 취소는 사용할 수 없습니다.'
        }
      }
      return result.message
    } finally { this.restoring.delete(ref.dir) }
  }

  // 이 글을 보내기 전에 대화를 압축해야 하는가. 길이는 실행에 물어야 알 수 있어서, 물을 까닭이 있을 때만 묻는다
  private async shouldCompact(s: Session, run: Run): Promise<CompactReason | null> {
    const settings = this.deps.compact?.()
    if (!settings || s.view.agent !== CLAUDE || !s.view.sessionId) return null
    const last = s.lastTurnAt ?? this.metas.get(s.view.sessionId)?.lastModified
    const idleMs = last === undefined ? 0 : (this.deps.now ?? Date.now)() - last
    if (settings.maxTokens === null && !idleLong(settings, idleMs)) return null
    const usage = await run.query.getContextUsage().catch(() => null)
    return typeof usage?.totalTokens === 'number' ? compactReason(settings, { tokens: usage.totalTokens, idleMs, floor: s.compactFloor }) : null
  }

  // 그 글을 보내기 직전의 파일 상태로 되돌린다. 대화는 그대로 둔다. 확인 창에서 취소하면 null
  async rewind(key: string, entryId: string, ask: (message: string, more?: boolean) => Promise<boolean>): Promise<string | null> {
    const s = this.get(key)
    this.userEntry(s, entryId)
    if (s.view.agent !== CLAUDE) return this.rewindLocal(s, entryId, ask)
    if (s.view.state === 'running' || s.view.state === 'requires_action') throw new Error(REWIND_BUSY)
    if (!s.view.sessionId) throw new Error(NO_CHECKPOINT)
    const query = (s.run ?? this.start(s)).query // 되돌리기는 살아 있는 실행에만 물을 수 있다
    if (!query.rewindFiles) throw new Error(CLAUDE_ONLY)
    const preview = await query.rewindFiles(entryId, { dryRun: true })
    if (!preview.canRewind) throw new Error(noCheckpoint(preview.error))
    const files = preview.filesChanged ?? []
    if (!files.length) return '그 뒤로 바뀐 파일이 없습니다.'
    const shown = files.slice(0, 8).map((f) => (isAbsolute(f) ? relative(s.view.dir, f) : f))
    const more = files.length > shown.length ? [`… 외 ${files.length - shown.length}개`] : []
    if (!(await ask([`파일 ${files.length}개를 이 글을 보내기 전 상태로 되돌릴까요? (+${preview.insertions ?? 0} −${preview.deletions ?? 0})`, ...shown, ...more].join('\n')))) return null
    const done = await query.rewindFiles(entryId)
    if (!done.canRewind) throw new Error(noCheckpoint(done.error))
    this.refreshGit(s.view.dir)
    return `파일 ${(done.filesChanged ?? files).length}개를 되돌렸습니다.${done.skippedLinks ? ` 링크가 걸린 ${done.skippedLinks}개는 건드리지 않았습니다.` : ''}`
  }

  // 그 글 바로 앞까지의 대화를 새 세션으로 갈라낸다. 파일은 건드리지 않는다. text는 새 세션의 입력창에 채울 글
  async fork(key: string, entryId: string, mode?: 'aside'): Promise<{ view: SessionView; text: string }> {
    const s = this.get(key)
    const { sessionId, dir, workspace, worktree, model, agent, effort } = s.view
    this.checkAgent(agent, model)
    const place = workspace && worktree ? { workspace, worktree } : undefined
    if (agent !== CLAUDE) {
      const branch = branchFrom(s.view, entryId, mode === 'aside')
      const text = mode === 'aside' ? '' : this.userEntry(s, entryId).text
      const title = branch.origin.title + (mode === 'aside' ? ' (곁대화)' : ' (갈래)')
      const child = this.create('new:' + randomUUID(), dir, null, title, [...branch.prefix], await this.deps.readGit(dir), 0, agent, place, false, branch)
      try {
        const run = child.run
        if (run?.initialModel) await late(run.initialModel)
        if (!run || child.run !== run || !child.view.sessionId) throw new Error('새 대화를 열기 전에 CLI가 종료되었습니다.')
        if (model && model !== child.view.model) await this.setModel(child.view.key, model)
        if (effort && effort !== child.view.effort && child.view.effortChoices.some(c => c.value === effort)) await this.setEffort(child.view.key, effort)
        return { view: child.view, text }
      } catch (error) {
        this.drop(child)
        throw error
      }
    }
    const { text } = this.userEntry(s, entryId)
    if (mode || !this.deps.sdk.forkSession) throw new Error(CLAUDE_ONLY)
    if (!sessionId) throw new Error(NOT_SAVED_YET)
    const messages = await this.deps.sdk.getSessionMessages(sessionId, { dir })
    const at = messages.findIndex((m) => m.uuid === entryId)
    if (at < 0) throw new Error(NOT_SAVED_YET)
    const before = messages[at - 1]?.uuid
    // 첫 글이면 가져갈 대화가 없다
    if (!before) return { view: this.create(`new:${randomUUID()}`, dir, null, NEW_SESSION_TITLE, [], await this.deps.readGit(dir), 0, CLAUDE, place).view, text }
    const title = `${s.view.title} (갈래)`
    const forked = (await this.deps.sdk.forkSession(sessionId, { dir, upToMessageId: before, title })).sessionId
    if (s.view.provider) this.deps.providers?.remember(forked, s.view.provider)
    const view = await this.load(workspace ?? dir, forked, { sessionId: forked, dir, title, lastModified: (this.deps.now ?? Date.now)(), agent: CLAUDE, ...(worktree ? { worktree } : {}) })
    this.get(view.key).started = true // 방금 여기서 만든 기록이라 다른 곳에서 쓰는 중일 수 없다
    return { view, text }
  }

  private userEntry(s: Session, entryId: string): Extract<Entry, { kind: 'user' }> {
    const entry = s.view.entries.find((e) => e.id === entryId)
    if (entry?.kind !== 'user') throw new Error('잘못된 요청')
    return entry
  }

  async interrupt(key: string, fromTeam = false): Promise<void> {
    const s = this.get(key)
    if (!fromTeam && s.view.teamId && this.deps.cancelTeam) return this.deps.cancelTeam(s.view.teamId)
    if (s.outbox.items.length) {
      s.outbox.stop('이전 응답이 중단되어 자동 전송을 멈췄습니다.')
      this.queueState(s)
    }
    if (s.preparing) { s.preparing.canceled = true; return }
    const run = s.run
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

  // 그 세션의 폴더와 에이전트에 있는 규칙만 지운다. 실행 중인 Claude 세션에도 바로 반영한다
  async removeAllowRule(key: string, ruleId: string): Promise<void> {
    const { agent, dir } = this.get(key).view
    if (!this.rules.list(agent, dir).some((r) => r.id === ruleId)) throw new Error('모르는 규칙입니다')
    this.rules.remove(ruleId)
    if (!(await this.rulesChanged(agent, dir))) throw new Error(REVOKE_PARTIAL)
  }

  async models(key: string): Promise<ModelChoice[]> {
    const s = this.get(key)
    const { run, view: { agent, provider } } = s
    if (this.deps.pauseClaude && agent === CLAUDE) return []
    if (agent !== CLAUDE) {
      if (!run) return []
      if (run.initialModel) await late(run.initialModel)
      if (s.run !== run) return []
      return toChoices(await run.query.supportedModels()).filter((m) => !this.deps.pauseClaude || !pausedModel(m.value))
    }
    const models = run ? toChoices(await run.query.supportedModels()) : await this.cliModels(`${CLAUDE}:${provider ?? LOGIN_PROVIDER}`, false, s.view.dir)
    if (s.run === run && s.view.agent === agent && s.view.provider === provider) {
      s.models = models
      this.patch(s, { effortChoices: effortChoices(s) })
    }
    return models
  }

  invalidateModels(id: string) { this.modelLists.delete(id) }

  cliModels(cli: string, force: boolean, dir?: string): Promise<ModelChoice[]> {
    const saved = this.modelLists.get(cli)
    if (saved && !force) return saved
    const active = this.probes
    active.set(cli, (active.get(cli) ?? 0) + 1)
    const list = this.idleModels(cli, dir).finally(() => {
      const n = (active.get(cli) ?? 1) - 1
      if (n) active.set(cli, n)
      else active.delete(cli)
    })
    this.modelLists.set(cli, list)
    list.catch(() => {
      if (this.modelLists.get(cli) === list) this.modelLists.delete(cli)
    })
    return list
  }

  private async idleModels(cli: string, dir?: string): Promise<ModelChoice[]> {
    const provider = cli.startsWith(`${CLAUDE}:`) ? cli.slice(CLAUDE.length + 1) : null
    this.checkAgent(provider ? CLAUDE : cli)
    const sdk = this.sdkOf(provider ? CLAUDE : cli)
    const env = provider && this.deps.providers ? this.deps.providers.env(provider, this.deps.env) : this.deps.env
    const cwd = dir ?? mkdtempSync(join(tmpdir(), 'wwg-models-'))
    const input = createQueue<SDKUserMessage>()
    let query: AgentRun | undefined
    try {
      query = sdk.query({ prompt: input.iterable, options: { cwd, env, persistSession: false, ...(provider && this.deps.claudePath ? { pathToClaudeCodeExecutable: this.deps.claudePath } : {}) } })
      // shortcut: ACP는 목록을 읽을 때마다 CLI 쪽에 빈 세션이 남을 수 있다, 세션 없이 목록을 묻는 방법이 생기면 바꾼다
      return toChoices(await late(provider ? query.supportedModels() : acpModels(query))).filter((m) => !this.deps.pauseClaude || !pausedModel(m.value))
    } finally {
      input.end()
      query?.close()
      if (dir === undefined) rmSync(cwd, { recursive: true, force: true })
    }
  }

  async setModel(key: string, model: string): Promise<void> {
    const s = this.get(key)
    this.checkAgent(s.view.agent, model)
    if (s.outbox.items.length || s.preparing || s.saving) throw new Error(SESSION_BUSY)
    if (s.view.teamId && (!s.view.subagent || s.view.entries.length)) throw new Error(SESSION_BUSY)
    const run = s.run
    let next = model || null
    if (s.view.agent !== CLAUDE) {
      if (!run?.initialModel) throw new Error('세션을 시작한 뒤에 바꿀 수 있습니다')
      const initial = await late(run.initialModel)
      if (s.run !== run) throw new Error('CLI가 종료되었습니다.')
      next ??= initial
      if (!next) throw new Error('이 CLI가 기본 모델을 알려 주지 않았습니다.')
    }
    const before = s.view.contextTokens
    if (run) await run.query.setModel(next ?? undefined)
    if (s.run !== run) return
    if (s.view.agent === CLAUDE) s.startModel = next
    const choices = effortChoices(s, next)
    const effort = choices.some((c) => c.value === s.view.effort) ? s.view.effort : null
    const reset = !effort && s.view.effort !== null
    if (!effort) s.startEffort = null
    const clear = s.view.model !== next && before === s.view.contextTokens
    this.patch(s, { model: next, effort, effortChoices: choices, ...(clear && EMPTY_CONTEXT) })
    if (reset && s.view.agent === CLAUDE && run) await this.setEffort(key, null)
    if (effort && run?.query.acpEffort && run.query.acpEffort()?.current !== effort) await this.setEffort(key, effort)
  }

  async setEffort(key: string, effort: string | null): Promise<void> {
    if (effort !== null && !isEffort(effort)) throw new Error('잘못된 요청')
    const s = this.get(key)
    if (s.view.teamId && (!s.view.subagent || s.view.entries.length)) throw new Error(SESSION_BUSY)
    const { run, view: { agent, provider } } = s
    this.checkAgent(agent)
    if (run?.initialModel) await late(run.initialModel)
    if ((agent !== CLAUDE && run?.owed) || s.preparing || s.saving || (s.outbox.items.length && !s.outbox.delivering)) throw new Error('답변 중에는 추가 메시지에서 추론 강도를 선택하세요.')
    if (agent === CLAUDE && effort !== null && !s.models.length) await this.models(key)
    if (s.run !== run || s.view.agent !== agent || s.view.provider !== provider) throw new Error('CLI가 종료되었습니다.')
    if (effort !== null && !s.view.effortChoices.some((c) => c.value === effort)) throw new Error('잘못된 요청')
    if (run) {
      if (agent === CLAUDE) {
        if (!run.query.applyFlagSettings) throw new Error('추론 강도를 바꿀 수 없습니다.')
        await run.query.applyFlagSettings({ effortLevel: effort as EffortLevel | null })
      } else if (run.query.setEffort && s.view.effortChoices.length) {
        await run.query.setEffort(effort)
      }
    }
    if (s.run !== run) return
    const applied = effort && run?.query.acpEffort ? run.query.acpEffort()?.current ?? null : effort
    s.startEffort = applied
    this.patch(s, { effort: applied, ...(run?.query.acpEffort && { effortChoices: effortChoices(s) }) })
  }

  // 아직 대화가 없는 새 세션만 다른 CLI로 바꾼다. 대화 기록은 CLI마다 따로 있어서 옮길 수 없다
  setAgent(key: string, agent: string): void {
    const s = this.get(key)
    this.checkAgent(agent)
    if (s.view.agent === agent) return
    this.sdkOf(agent)
    if (s.view.teamId || s.outbox.items.length || s.preparing || s.saving || !key.startsWith('new:') || s.view.entries.length > 0 || s.view.state === 'running' || s.view.state === 'requires_action') throw new Error('대화를 시작한 세션은 다른 CLI로 바꿀 수 없습니다. 새 세션에서 골라 주세요.')
    this.park(s)
    s.started = false
    s.errored = false
    s.startMode = null
    s.startModel = null
    s.startEffort = null
    s.models = []
    const provider = agent === CLAUDE ? (this.deps.providers?.forSession(null, s.view.workspace ?? s.view.dir) ?? LOGIN_PROVIDER) : null
    this.sync(s, { agent, provider, imageInput: undefined, sessionId: null, model: null, effort: null, effortChoices: [], permissionMode: null, ...EMPTY_CONTEXT, turnUsage: null, turnId: undefined, allowRules: this.rules.list(agent, s.view.dir) })
    if (agent !== CLAUDE) this.start(s)
  }

  async setPermissionMode(key: string, mode: PermissionModeChoice): Promise<void> {
    const s = this.get(key)
    if (s.run) await s.run.query.setPermissionMode(mode)
    s.startMode = mode // 오류 뒤에 다시 시작할 때도 고른 모드를 지킨다
    this.patch(s, { permissionMode: mode })
  }

  // 프로바이더는 프로세스를 띄울 때 정해진다. 쉬고 있는 프로세스를 닫고 다음 전송에서 같은 세션을 새 프로바이더로 잇는다
  setProvider(key: string, provider: string): void {
    const s = this.get(key)
    if (s.view.agent !== CLAUDE) throw new Error('Claude 세션에서만 바꿀 수 있습니다')
    if (!this.deps.providers?.has(provider)) throw new Error('모르는 사용 CLI입니다')
    if (s.view.state === 'running' || s.view.state === 'requires_action') throw new Error('실행 중에는 바꿀 수 없습니다. 끝나거나 멈춘 뒤에 바꿔 주세요')
    if (s.view.provider === provider) return
    this.park(s)
    s.startModel = null
    s.startEffort = null
    s.models = []
    if (s.view.sessionId) this.deps.providers.remember(s.view.sessionId, provider)
    // 모델 이름은 프로바이더마다 달라서 새 프로세스가 알려 줄 때까지 비운다
    this.sync(s, { provider, model: null, effort: null, effortChoices: [], ...EMPTY_CONTEXT, turnUsage: null, turnId: undefined })
  }

  isActive(key: string): boolean {
    const s = this.sessions.get(key)
    const view = s?.view
    return !!s?.outbox.items.length || !!s?.saving || !!s?.preparing || (!!view && this.isRestoring(view.dir)) || !!view?.teamId || view?.state === 'running' || view?.state === 'requires_action'
  }

  private probes = new Map<string, number>()

  busyAgent(id: string): boolean {
    if (this.probes.has(id)) return true
    // 첫 상태를 받기 전에는 화면에 대기로 보여도 ACP가 세션을 열고 있다.
    return [...this.sessions.values()].some((s) => s.view.agent === id && (this.isActive(s.view.key) || (s.run && s.sdkState === null)))
  }

  agentChanged(id: string, removed: boolean, keepSettings = false): void {
    this.modelLists.delete(id)
    for (const s of this.sessions.values()) {
      if (s.view.agent !== id) continue
      if (removed) this.drop(s)
      else {
        this.park(s)
        if (keepSettings) { this.sync(s); continue }
        s.startEffort = null
        this.sync(s, { model: null, effort: null, effortChoices: [] })
      }
    }
    if (removed) {
      for (const [key, meta] of this.metas) if (meta.agent === id) this.metas.delete(key)
    }
  }

  worktreeOf(key: string): WorktreeRef | null {
    return this.get(key).view.worktree ?? null
  }

  // 그 워크트리에서 응답을 기다리거나 실행 중인 세션이 있는가
  busyIn(path: string): boolean {
    return [...this.sessions.values()].some((s) => s.view.worktree?.path === path && this.isActive(s.view.key))
  }

  // 세션을 닫고 화면에서도 뺀다
  private drop(s: Session): void {
    const run = s.run
    s.run = null
    if (run) {
      run.pending.cancelAll()
      run.queue.end()
      run.query.close()
    }
    this.releaseAttachments(s)
    this.pictures.drop(s.view.key)
    this.sessions.delete(s.view.key)
    if (s.view.sessionId) this.metas.delete(s.view.sessionId)
    this.deps.emit({ type: 'gone', key: s.view.key })
  }

  // 워크트리를 지우기 전에 그 안의 세션을 닫는다
  async dropWorktree(path: string): Promise<void> {
    for (const s of [...this.sessions.values()]) if (s.view.worktree?.path === path) this.drop(s)
  }

  // 이름 바꾸기·보관·삭제는 목록에서 본 세션(또는 보관한 세션)만 다룬다
  private known(sessionId: string): SessionMeta {
    const meta = this.metas.get(sessionId)
    if (!meta) throw new Error('모르는 세션입니다')
    return meta
  }

  // 실행 중이면 거절하고, 열려 있으면 닫는다
  private busy(sessionId: string): boolean {
    return [...this.sessions.values()].some((s) => s.view.sessionId === sessionId && this.isActive(s.view.key))
  }

  private release(sessionId: string): void {
    if (this.busy(sessionId)) throw new Error(SESSION_BUSY)
    for (const s of [...this.sessions.values()]) if (s.view.sessionId === sessionId) this.drop(s)
  }

  async rename(sessionId: string, title: string): Promise<void> {
    const meta = this.known(sessionId)
    const name = title.trim().slice(0, 120)
    if (!name) throw new Error('이름을 적어 주세요.')
    const rename = this.sdkOf(meta.agent).renameSession
    if (!rename) throw new Error('이 에이전트의 세션은 이름을 바꿀 수 없습니다.')
    await rename(sessionId, name, { dir: meta.dir })
    meta.title = name
    for (const s of this.sessions.values()) if (s.view.sessionId === sessionId) this.patch(s, { title: name })
  }

  // 목록에서 숨긴다. 기록은 그대로 두고, 14일 뒤 sweep이 지운다
  archive(sessionId: string): void {
    const meta = this.known(sessionId)
    if (!this.deps.archive) throw new Error('보관함을 쓸 수 없습니다')
    this.release(sessionId)
    this.metas.delete(sessionId)
    this.deps.archive.add({ sessionId, agent: meta.agent, dir: meta.dir, title: meta.title, archivedAt: (this.deps.now ?? Date.now)() })
  }

  archived(): Archived[] {
    return this.deps.archive?.all() ?? []
  }

  // 보관함에서 빼면 다음 목록 읽기에 다시 나온다
  restore(sessionId: string): void {
    if (!this.deps.archive?.take(sessionId)) throw new Error('모르는 세션입니다')
  }

  // 영구 삭제. 기록 파일을 지워서 되돌릴 수 없다. 취소하면 false
  async remove(sessionId: string, ask: (message: string) => Promise<boolean>): Promise<boolean> {
    const target = this.deps.archive?.all().find((a) => a.sessionId === sessionId) ?? this.known(sessionId)
    if (this.busy(sessionId)) throw new Error(SESSION_BUSY)
    if (!(await ask(`"${target.title}" 세션을 영구 삭제할까요?\n\n대화 기록 파일을 지웁니다. 되돌릴 수 없습니다.`))) return false
    this.release(sessionId) // 묻는 사이에 실행을 시작했으면 여기서 거절한다
    await this.purge(target)
    return true
  }

  private async purge(target: { sessionId: string; agent: string; dir: string }): Promise<void> {
    const del = this.sdkOf(target.agent).deleteSession
    if (!del) throw new Error('이 에이전트의 세션은 지울 수 없습니다.')
    await del(target.sessionId, { dir: target.dir })
    await this.deps.turns?.remove(target)
    this.metas.delete(target.sessionId)
    this.deps.archive?.take(target.sessionId)
  }

  // 보관한 지 오래된 세션을 지운다. 지운 수를 돌려준다
  async sweep(): Promise<number> {
    const now = (this.deps.now ?? Date.now)()
    let removed = 0
    for (const a of (this.deps.archive?.all() ?? []).filter((r) => isExpired(r.archivedAt, now))) {
      try {
        await this.purge(a)
        removed++
      } catch {
        // 기록이 이미 없거나 지우지 못했다. 보관함에서만 빼서 다음에 또 시도하지 않는다(남아 있으면 목록에 다시 나온다)
        this.deps.archive?.take(a.sessionId)
      }
    }
    return removed
  }

  // 알림에 쓸 세션 이름과 폴더. 모르는 세션이면 null
  describe(key: string): { title: string; dir: string } | null {
    const view = this.sessions.get(key)?.view
    return view ? { title: view.title, dir: view.dir } : null
  }

  hasRunningWork(): boolean {
    for (const s of this.sessions.values()) if (s.run && working(s.view)) return true
    return false
  }

  pendingMessages() {
    const items = [...this.sessions.values()].flatMap(s => s.outbox.items)
    return { ids: new Set(items.map(i => i.record?.id)), total: items.length, saved: items.filter(i => i.backup === 'saved').length,
      images: items.reduce((n,i) => n + i.images.length,0) }
  }

  activeCount(): number {
    return [...this.sessions.values()].filter((s) => this.isActive(s.view.key)).length
  }

  private releaseAttachments(s: Session) {
    for (const discard of s.attachments ?? []) discard()
    s.attachments = undefined
  }

  async closeAll(): Promise<void> {
    for (const timer of this.gitTimers.values()) clearTimeout(timer)
    this.gitTimers.clear()
    for (const s of this.sessions.values()) {
      if (this.park(s)) this.sync(s)
      this.releaseAttachments(s)
    }
  }

  // 프로세스만 닫는다. 대화는 화면에 남고, 다음 전송에서 같은 세션을 이어서 다시 띄운다
  private park(s: Session): boolean {
    const run = s.run
    if (!run) return false
    s.run = null
    s.sdkState = null
    run.pending.cancelAll()
    run.queue.end()
    run.query.close()
    return true
  }

  // 스스로 띄운 세션은 차례의 결과가 오고, 쉬는 상태가 되고, 그 세션이 띄운 작업까지 끝나면 닫는다
  private settle(s: Session, run: Run): void {
    if (s.outbox.items.length || !s.autoClose || s.run !== run || run.owed > 0 || s.sdkState !== 'idle' || s.view.pending.length || s.view.tasks.some((t) => t.status === 'running')) return
    s.autoClose = false
    this.park(s)
  }

  private modelLists = new Map<string, Promise<ModelChoice[]>>()

  private sdkOf(agent: string): Sdk {
    const sdk = agent === CLAUDE ? this.deps.sdk : this.deps.agents?.[agent]
    if (!sdk) throw new Error('모르는 CLI입니다')
    return sdk
  }

  private get(key: string): Session {
    const s = this.sessions.get(key)
    if (!s) throw new Error('모르는 세션입니다')
    return s
  }

  private create(key: string, dir: string, sessionId: string | null, title: string, entries: Entry[], git: GitInfo, seq: number, agent: string, place?: { workspace: string; worktree: WorktreeRef }, delegated = false, branch?: Branch, restored?: Book): Session {
    // 워크트리 세션은 원래 작업공간의 기본 프로바이더를 따른다
    const provider = agent === CLAUDE ? (this.deps.providers?.forSession(sessionId, place?.workspace ?? dir) ?? LOGIN_PROVIDER) : null
    const view: SessionView = { key, sessionId, ...(delegated || (sessionId && this.metas.get(sessionId)?.subagent) ? { subagent: true } : {}), agent, provider, dir, ...place, title, state: 'idle', entries, streamingText: '', summary: summarize(entries), tasks: [], pending: [], git, model: null, effort: null, effortChoices: [], permissionMode: null, contextPercent: null, usage: (sessionId && this.deps.usage?.of(sessionId)) || null, allowRules: this.rules.list(agent, dir) }
    const s: Session = { view, outbox: new Followups(this.deps.backupFollowup), run: null, sdkState: null, errored: false, started: false, startMode: null, startModel: null, models: [], startEffort: null, seq, sawContext: false, lastTurnAt: null, compacting: null, compactFloor: null, autoClose: false }
    if (restored) s.restored = restored
    if (branch) {
      s.branch = branch
      view.origin = branch.origin
    }
    this.sessions.set(key, s)
    if (sessionId && agent === 'deepseek') void this.readDsh(s, false)
    // ACP 에이전트는 열 때 띄운다. 기록을 파일로 읽을 수 없어 띄워야 지난 대화를 다시 보내 주고, 새 세션도 첫 글 전에 모델을 고를 수 있다
    if (agent !== CLAUDE) this.start(s)
    return s
  }

  private async load(workspace: string, sessionId: string, meta: SessionMeta | undefined): Promise<SessionView> {
    const agent = meta?.agent ?? CLAUDE
    const dir = meta?.dir ?? workspace // 워크트리 세션은 워크트리 안에서 이어 한다
    const [messages, git] = await Promise.all([this.sdkOf(agent).getSessionMessages(sessionId, { dir }).catch(() => []), this.deps.readGit(dir)])
    const entries = applyOps([], messages.flatMap((m, i) => toOps(m, i, (source) => this.pictures.keep(sessionId, source))))
    const title = meta?.title ?? summarize(entries).goal?.slice(0, 60) ?? NEW_SESSION_TITLE
    const restored = agent !== CLAUDE ? await this.deps.turns?.read({ dir, agent, sessionId }).catch(() => undefined) : undefined
    const prefix = restored?.branch?.prefix ?? []
    const s = this.create(sessionId, dir, sessionId, title, [...prefix, ...entries], git, messages.length, agent,
      meta?.worktree ? { workspace, worktree: meta.worktree } : undefined, false, restored?.branch, restored)
    return s.view
  }

  private start(s: Session): Run {
    this.checkAgent(s.view.agent, s.startModel)
    const queue = createQueue<SDKUserMessage>()
    const pending = new PendingRequests((list) => this.sync(s, { pending: list }), this.alwaysPolicy(s))
    const options: Options = {
      ...this.ruleSettings(s.view.agent, s.view.dir),
      cwd: s.view.dir,
      resume: s.view.sessionId ?? undefined,
      // 권한은 사용자의 Claude Code 설정을 그대로 따른다. settingSources를 넘기지 않으면 모든 설정을 읽는다
      env: { ...this.providerEnv(s), CLAUDE_CODE_ENABLE_TODO_TOOLS: '1', CLAUDE_CODE_ENABLE_TASKS: '0', CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1' },
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      includePartialMessages: true,
      enableFileCheckpointing: true, // 글마다 파일 상태를 남겨 그 지점으로 되돌릴 수 있게 한다
      canUseTool: (name, input, o) => pending.ask(name, input, o),
    }
    const library = this.deps.library?.(s.view.agent) ?? {}
    const subagents = s.view.agent === CLAUDE ? this.deps.subagents?.({ dir: s.view.dir, env: options.env as Record<string, string>, ask: (n, i, o) => pending.ask(n, i, o) }) : undefined
    const append = [library.append, subagents?.append, !options.resume && s.branch && contextOf(s.branch.prefix)].filter(Boolean).join('\n\n')
    if (append) options.systemPrompt = { type: 'preset', preset: 'claude_code', append }
    if (library.mcpServers || subagents?.mcpServers) options.mcpServers = { ...library.mcpServers, ...subagents?.mcpServers }
    if (library.allowedTools?.length) options.allowedTools = library.allowedTools
    if (s.startMode) options.permissionMode = s.startMode
    if (s.startModel) options.model = s.startModel
    if (s.view.agent === CLAUDE && s.startEffort) options.effort = s.startEffort as EffortLevel
    if (this.deps.claudePath) options.pathToClaudeCodeExecutable = this.deps.claudePath
    // 프로세스가 죽은 뒤 다시 띄우는 경우다. 처음 열 때(load)는 대화가 비어 있어서 다시 받은 기록을 그대로 쓴다
    const replaying = s.view.agent !== CLAUDE && options.resume !== undefined && s.view.entries.length > (s.branch?.prefix.length ?? 0)
    const acpEffort = s.view.agent !== CLAUDE && s.startEffort
    const onContext = (usage: ContextSample) => {
      if (s.run?.queue === queue) this.patch(s, this.reading(s, usage))
    }
    const onUsage = (turnUsage: TurnTokens, interim = false) => {
      if (s.run?.queue !== queue || s.run.owed !== 1) return
      this.patch(s, { turnUsage, turnUsageInterim: interim })
    }
    const query = this.sdkOf(s.view.agent).query({ prompt: queue.iterable, options, ...(acpEffort && { acpEffort }), ...(s.view.agent !== CLAUDE && { onContext, onUsage, delegated: s.view.subagent, compact: this.deps.compact, pauseClaude: this.deps.pauseClaude }) })
    const run: Run = { query, queue, pending, replaying, fresh: options.resume === undefined, owed: 0 }
    if (s.view.agent !== CLAUDE) {
      // ACP는 초기화 응답이 와야 모델을 고를 수 있고 그때의 값이 기본 모델이다.
      run.initialModel = new Promise((resolve) => { run.onInit = resolve })
      if (s.view.usage) run.acpBase = s.view.usage
    }
    s.run = run
    s.started = true
    void this.pump(s, run)
    return run
  }

  private providerEnv(s: Session): Record<string, string> {
    const { providers, env } = this.deps
    return providers && s.view.provider ? providers.env(s.view.provider, env) : env
  }

  // Claude 세션: Claude Code가 준 허용 규칙 제안을 "항상 허용"으로 내고, 저장한 규칙은 Claude Code가 맞춰 본다(설정의 ask·deny 규칙이 먼저다).
  // ACP 에이전트: 에이전트에게는 늘 '이번 한 번'으로만 답하고, 규칙은 WWG가 맞춰 본다. 그래야 규칙이 WWG에 보이고 지울 수 있다
  private alwaysPolicy(s: Session): AlwaysPolicy {
    const { agent, dir } = s.view
    const offer = (drafts: RuleDraft[]): Always | null =>
      drafts.length ? { labels: drafts.map(ruleLabel), save: () => { this.rules.add(agent, dir, drafts); void this.rulesChanged(agent, dir) } } : null
    if (agent === CLAUDE) return { always: (_name, _input, opts) => offer(draftsFromSuggestions(opts)) }
    return {
      autoAllow: (name, input) => matchesAcp(this.rules.list(agent, dir), name, input),
      always: (name, input) => {
        const draft = acpDraft(name, input)
        return draft ? offer([draft]) : null
      },
    }
  }

  // Claude Code의 flag 설정 층에 허용 규칙을 넣는다. 사용자의 설정 파일은 건드리지 않는다
  private ruleSettings(agent: string, dir: string): Pick<Options, 'settings'> {
    const allow = agent === CLAUDE ? this.rules.list(agent, dir).map(ruleString) : []
    return allow.length ? { settings: { permissions: { allow } } } : {}
  }

  // 규칙이 바뀌면 같은 폴더·에이전트의 화면과 실행 중인 Claude 세션에 알린다. 모두 반영했으면 true
  private async rulesChanged(agent: string, dir: string): Promise<boolean> {
    const list = this.rules.list(agent, dir)
    const allow = list.map(ruleString)
    const applied = await Promise.all(
      [...this.sessions.values()].filter((s) => s.view.agent === agent && s.view.dir === dir).map(async (s) => {
        this.patch(s, { allowRules: list })
        const apply = agent === CLAUDE ? s.run?.query.applyFlagSettings : undefined
        if (!apply || !s.run) return true
        try {
          await apply.call(s.run.query, { permissions: allow.length ? { allow } : null })
          return true
        } catch (err) {
          console.error('WWG: 허용 규칙 반영 실패', err)
          return false
        }
      }),
    )
    return applied.every(Boolean)
  }

  private async pump(s: Session, run: Run): Promise<void> {
    try {
      for await (const msg of run.query) {
        try {
          if (s.run !== run) continue
          if (msg.type === 'result' && run.owed === 1 && (!s.view.teamId || s.view.subagent) && s.view.agent !== CLAUDE && this.deps.turns) {
            await this.saveTurn(s)
            if (s.run !== run) continue
          }
          const metered = msg.type === 'result' && s.view.agent === 'deepseek' && await this.readDsh(s, true)
          if (s.run === run) this.handle(s, run, msg, metered)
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
      run.onInit?.(null)
      const current = s.run === run // closeAll이 먼저 버렸으면 건드리지 않는다
      if (current) {
        if (s.outbox.items.length) {
          s.outbox.stop('CLI가 종료되었습니다. 대기 메시지를 확인하고 다시 시작하세요.')
          this.queueState(s)
        }
        if (s.snapshot && !s.view.teamId && !s.preparing) {
          s.snapshot.reason = '실행이 끝나기 전에 CLI가 닫혔습니다.'
          await this.saveTurn(s)
        }
        s.run = null
        s.sdkState = null
      }
      run.queue.end()
      run.pending.cancelAll()
      if (current && run.owed > 0) this.deps.turnEnded?.(s.view.key, '작업을 마치기 전에 CLI가 종료되었습니다.')
      if (current) this.sync(s, { streamingText: '', ...(s.view.compacting ? { compacting: false } : {}) })
    }
  }

  private handle(s: Session, run: Run, msg: SDKMessage, metered: boolean): void {
    switch (msg.type) {
      case 'system':
        if (msg.subtype === 'init') {
          if (s.view.agent !== CLAUDE) {
            s.fallback = ('supportsReplay' in msg && msg.supportsReplay === false) || ('resumedWithoutHistory' in msg && !!msg.resumedWithoutHistory)
            if (!run.replaying && 'resumedWithoutHistory' in msg && msg.resumedWithoutHistory) {
              const history = s.restored?.history
              if (history?.length) {
                this.apply(s, history.map(entry => ({ op: 'add', entry })))
                this.note(s, s.restored?.clipped ? 'WWG에서 최근 대화의 텍스트만 복원했습니다.' : 'WWG에서 대화 텍스트를 복원했습니다.')
              } else this.note(s, '지난 세션을 이어갑니다. 이 CLI는 이전 대화 내용을 화면에 다시 보내지 않습니다.')
            }
            if (s.restored) {
              this.patch(s, { checkpoints: linked(s.view, s.restored).marks })
              s.restored = undefined
            }
          }
          run.onInit?.(msg.model)
          run.replaying = false
          const choices = effortChoices(s, msg.model)
          let effort = run.query.acpEffort ? run.query.acpEffort()?.current ?? null : msg.effort
          if (effort === undefined && s.view.effort && s.models.length && !choices.some((c) => c.value === s.view.effort)) effort = null
          if (s.startEffort && effort !== undefined) s.startEffort = effort
          this.patch(s, {
            ...(s.view.agent !== CLAUDE && { imageInput: 'imageInput' in msg && msg.imageInput === true }),
            sessionId: msg.session_id, model: msg.model, permissionMode: msg.permissionMode,
            ...(effort !== undefined && { effort }),
            ...(choices.length || s.view.effortChoices.length ? { effortChoices: choices } : {}),
          })
          if (s.view.agent === CLAUDE && !s.models.length) void this.models(s.view.key).catch(() => {})
          if (s.view.provider) this.deps.providers?.remember(msg.session_id, s.view.provider)
        } else if (msg.subtype === 'compact_boundary') {
          const { pre_tokens, post_tokens } = msg.compact_metadata
          this.note(s, compactNote(s.compacting, pre_tokens, post_tokens))
          s.compacting = null
          s.compactFloor = post_tokens ?? null
          this.patch(s, { compacting: false, ...this.reading(s, { totalTokens: post_tokens, maxTokens: s.view.contextTokens?.limit ?? undefined }) })
        } else if (msg.subtype === 'status') {
          if (msg.compact_result === 'failed') {
            this.note(s, `대화를 압축하지 못했습니다: ${msg.compact_error || '알 수 없는 까닭'}`)
            s.compacting = null
          }
          const compacting = msg.status === 'compacting'
          if (compacting !== (s.view.compacting ?? false)) this.patch(s, { compacting })
        } else if (msg.subtype === 'session_state_changed') {
          s.sdkState = msg.state
          if (msg.state === 'idle') this.advance(s)
          this.sync(s)
          this.settle(s, run)
        } else if (msg.subtype === 'task_started' || msg.subtype === 'background_tasks_changed' || msg.subtype === 'task_notification') {
          this.patch(s, { tasks: applyTaskMessage(s.view.tasks, msg) })
          this.settle(s, run)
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
        if (run.replaying) return
        // 압축 요약은 기록을 읽을 때만 알림이 된다. 실행 중에는 compact_boundary가 이미 알렸다
        const ops = toOps(msg, s.seq++, (source) => this.pictures.keep(s.view.key, source)).filter((o) => !(o.op === 'add' && o.entry.kind === 'note'))
        // 하위 에이전트의 메시지는 본 대화의 스트리밍 글과 컨텍스트 사용량을 건드리지 않는다
        const main = msg.type === 'assistant' && msg.parent_tool_use_id === null
        const extra: Patch = main ? { streamingText: '' } : {}
        if (msg.type === 'assistant' && main && msg.context_usage) {
          const usage = msg.context_usage
          Object.assign(extra, this.reading(s, { totalTokens: usage.total_tokens, rawMaxTokens: usage.raw_max_tokens, percentage: usage.percentage }))
          s.sawContext = true
        }
        this.apply(s, ops, extra)
        if (ops.some((o) => o.op === 'result')) this.refreshGit(s.view.dir)
        return
      }
      case 'result':
        s.lastTurnAt = (this.deps.now ?? Date.now)()
        this.refreshGit(s.view.dir)
        // ACP의 getContextUsage는 방금 본 usage_update를 그대로 돌려준다. 지난 보고 시각을 덮어쓰지 않는다.
        if (!s.sawContext && s.view.agent === CLAUDE) {
          const turnId = s.view.turnId
          const before = s.view.contextTokens
          const model = s.view.model
          void run.query.getContextUsage().then(
            (usage) => {
              if (s.run === run && turnId === s.view.turnId && before === s.view.contextTokens && model === s.view.model) this.patch(s, this.reading(s, usage))
            },
            () => {},
          )
        }
        s.sawContext = false
        if (!metered) this.recordUsage(s, run, msg)
        if (msg.is_error) {
          const reason = msg.subtype === 'success' ? msg.result : msg.errors.join('\n') || msg.subtype
          if (s.outbox.interrupting && reason === '작업을 중단했습니다.') this.note(s, '다음 메시지 전송을 위해 응답을 중단했습니다.')
          else {
            this.addError(s, reason)
            s.outbox.stop('응답에 문제가 생겨 자동 전송을 멈췄습니다.')
            if (s.outbox.items.length) this.queueState(s)
          }
        }
        run.owed = Math.max(0, run.owed - 1)
        if (run.owed === 0 && s.sdkState === 'idle') this.advance(s)
        if (run.owed === 0) this.deps.turnEnded?.(s.view.key, msg.is_error ? (msg.subtype === 'success' ? msg.result : msg.errors.join('\n')) || '작업 실패' : undefined)
        this.settle(s, run)
        return
    }
  }

  // 누적 비용과 토큰. 세션 요약에 보이고, 늘어난 만큼이 폴더·프로바이더별 합계에 쌓인다
  private async readDsh(s: Session, finished: boolean): Promise<boolean> {
    const { sessionId, key, turnId, usage } = s.view
    if (!sessionId || !this.deps.dshMeter) return false
    try {
      const { total, last } = await this.deps.dshMeter(sessionId)
      if (!total) return false
      if (this.sessions.get(key) !== s || sessionId !== s.view.sessionId || turnId !== s.view.turnId) return true
      const changed = !usage || total.inputTokens !== usage.inputTokens || total.outputTokens !== usage.outputTokens
      if (changed) this.patch(s, { usage: total, ...(finished && last && last.inputTokens + last.outputTokens > 0 && {
        turnUsageInterim: false, turnUsage: { inputTokens: last.inputTokens, outputTokens: last.outputTokens, totalTokens: last.inputTokens + last.outputTokens },
      }) })
      return true
    } catch { return false }
  }

  private recordUsage(s: Session, run: Run, msg: { total_cost_usd?: unknown; modelUsage?: unknown }): void {
    const total = usageOfResult(msg)
    if (!total) return
    // ACP 토큰은 프로세스마다 0부터 세므로 첫 차례가 이전 합계보다 커도 이어 붙인다
    if (run.acpBase) {
      total.inputTokens += run.acpBase.inputTokens
      total.outputTokens += run.acpBase.outputTokens
      total.costUsd ??= run.acpBase.costUsd
    }
    const previous = s.view.usage
    const delta = s.view.agent === CLAUDE && run.owed === 1 && msg.modelUsage && (previous || run.fresh)
      ? previous ? usageDelta(previous, total) : total : null
    this.patch(s, { usage: total, ...(delta && { turnUsage: {
      inputTokens: delta.inputTokens, outputTokens: delta.outputTokens, totalTokens: delta.inputTokens + delta.outputTokens,
    } }) })
    if (!s.view.sessionId) return
    try {
      const fresh = !run.fresh && s.view.agent !== CLAUDE ? 'tokens' : run.fresh
      this.deps.usage?.record({ sessionId: s.view.sessionId, workspace: s.view.workspace ?? s.view.dir, provider: s.view.agent === 'opencode' && s.view.model?.startsWith('wwg-coralbricks/') ? 'opencode/coral' : s.view.provider ?? s.view.agent, total, fresh, now: (this.deps.now ?? Date.now)() })
    } catch (err) {
      console.error('WWG: 사용량 저장 실패', err) // 합계에 빠질 뿐 대화는 계속한다
    }
  }

  private reading(s: Session, sample: ContextSample) {
    const reading = contextReading(sample)
    if (!reading.contextTokens && reading.contextPercent === null) return EMPTY_CONTEXT
    return { ...reading, contextReport: { turn: s.view.turnId, at: (this.deps.now ?? Date.now)() } }
  }

  private note(s: Session, text: string): void {
    this.apply(s, [{ op: 'add', entry: { kind: 'note', id: `local:${s.seq++}`, text } }])
  }

  private addError(s: Session, raw: string): void {
    const text = this.deps.providers?.redact(raw || '알 수 없는 오류') ?? (raw || '알 수 없는 오류')
    const { providers } = this.deps
    const login = !s.view.provider || !providers?.has(s.view.provider) || providers.kind(s.view.provider) === 'login'
    const hinted = s.view.agent === CLAUDE && AUTH_ERROR.test(text) ? `${text}\n${login ? NOT_LOGGED_IN_HINT : PROVIDER_HINT}` : text
    this.apply(s, [{ op: 'add', entry: { kind: 'error', id: `local:${s.seq++}`, text: hinted } }])
  }

  // 대화 항목을 반영하고, 요약과 함께 알린다
  private apply(s: Session, ops: EntryOp[], extra: Patch = {}): void {
    let patch = extra
    if (ops.length) {
      s.view.entries = applyOps(s.view.entries, ops)
      this.deps.emit({ type: 'ops', key: s.view.key, ops })
      // 복원 중 같은 첫 메시지를 도구·답변마다 화면으로 다시 복사하지 않는다.
      const summary = summarize(s.view.entries)
      if (!isDeepStrictEqual(summary, s.view.summary)) patch = { ...extra, summary }
    }
    if (Object.keys(patch).length) this.patch(s, patch)
  }

  private sync(s: Session, patch: Patch = {}): void {
    const state = deriveState({ sdkState: s.preparing || s.saving || s.outbox.delivering ? 'running' : s.sdkState, pendingCount: (patch.pending ?? s.view.pending).length, errored: s.errored })
    // 프로세스가 사라지면 완료 알림이 못 온 하위 작업도 더는 실행 중이 아니다.
    if (!s.run && s.view.tasks.some((t) => t.status === 'running')) {
      patch = { ...patch, tasks: s.view.tasks.filter((t) => t.status === 'failed') }
    }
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
