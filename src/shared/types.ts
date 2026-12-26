import type { CliRequest, CliActivity, CliInventory } from './cli'
import type { AgentInput, AgentSettings } from './agents'
import type { Archived } from './archive'
import type { CompactSettings } from './compaction'
import type { Look } from './themes'
import type { ImageInput } from './attachments'
import type { ProviderInput, ProviderState } from './providers'
import type { CliLimits } from './limits'
import type { ModelSettings } from './models'
import type { TeamSettings } from './team-settings'
import type { MultiSettings } from './multi'
import type { SubagentSettings } from './subagents'
import type { Usage, UsageReport } from './usage'

export type SessionState = 'running' | 'requires_action' | 'idle' | 'error'
export type PermissionModeChoice = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'autoApprove' | 'readOnly' | 'fullAccess' | 'allowAll'

export type Entry =
  | { kind: 'user'; id: string; text: string; images?: number; previews?: string[] } // images: 함께 보낸 이미지 장수
  | { kind: 'assistant'; id: string; text: string; picture?: string; pictureFallbacks?: string[]; decisionId?: string }
  | { kind: 'tool'; id: string; name: string; input: unknown; result?: string; isError?: boolean; decisionId?: string }
  | { kind: 'error'; id: string; text: string }
  | { kind: 'note'; id: string; text: string } // 대화 사이에 남기는 알림 한 줄(자동 압축)

export type EntryOp =
  | { op: 'add'; entry: Entry }
  | { op: 'result'; toolId: string; result: string; isError: boolean }

export type Todo = { content: string; status: 'pending' | 'in_progress' | 'completed'; activeForm?: string }
export type SessionSummary = { goal: string | null; todos: Todo[]; todoDone: number; todoTotal: number }
export type BgTask = { id: string; description: string; kind: string; status: 'running' | 'completed' | 'failed' | 'stopped' }

export type FileChange = { path: string; added: number | null; deleted: number | null }
export type GitInfo = { isRepo: boolean; branch: string | null; changes: FileChange[] }
export type DiffLine = { kind: 'hunk' | 'add' | 'del' | 'ctx' | 'note'; text: string; oldNo: number | null; newNo: number | null }
// gone: 지금은 변경 목록에 없는 경로. folder: 추적되지 않은 폴더(안의 파일을 따로 보여 주지 않는다)
export type FileDiff = { path: string; status: 'text' | 'binary' | 'folder' | 'gone'; lines: DiffLine[]; truncated: boolean }

export type Question = { question: string; header: string; options: { label: string; description: string }[]; multiSelect: boolean }
export type PendingRequest =
  | { id: string; kind: 'permission'; toolName: string; input: Record<string, unknown>; always?: string[] } // always: "항상 허용"을 누르면 저장할 규칙의 이름. 없으면 그 버튼이 없다
  | { id: string; kind: 'question'; questions: Question[] }
export type RequestAnswer =
  | { kind: 'allow' }
  | { kind: 'allowAlways' } // 이번 호출을 허용하고 규칙을 저장한다
  | { kind: 'deny' }
  | { kind: 'answers'; answers: Record<string, string | string[]> }

// "항상 허용" 규칙. 폴더(작업공간)와 에이전트마다 따로 둔다. ruleContent가 null이면 그 도구의 모든 호출이다
export type AllowRule = { id: string; agent: string; dir: string; toolName: string; ruleContent: string | null; createdAt: number }

export const CLAUDE = 'claude'
export type AgentChoice = { id: string; name: string; subagent?: boolean }
// dir은 세션이 도는 폴더다. 워크트리 세션은 워크트리 안의 폴더이고, 목록에서는 원래 작업공간 아래에 묶인다
export type WorktreeRef = { path: string; branch: string }
export type SessionMeta = { subagent?: boolean; parent?: string; sessionId: string; dir: string; title: string; lastModified: number; agent: string; worktree?: WorktreeRef }
export type OpenOptions = { worktree?: boolean; worktreeOf?: string } // 새 워크트리를 만들거나 지정한 세션의 워크트리를 이어 쓴다
// 하위 에이전트 세션을 부모 세션의 작업으로 새로 연다. 부모가 돌고 있지 않으면 그 대화가 이어지지 않는다
export type SubagentOpen = { parent: string; title: string; agent: string; task: string }

// 예약 실행. 시각은 이 Mac의 지역 시간으로 계산한다
export type Repeat = { kind: 'once'; at: number } | { kind: 'daily'; time: string } | { kind: 'interval'; minutes: number }
export type ScheduleInput = { workspace: string; agent: string; prompt: string; repeat: Repeat; worktree: boolean }
export type Schedule = ScheduleInput & { id: string; enabled: boolean; nextRun: number | null; lastRun: number | null; lastResult: string | null }
// 설치한 스킬·플러그인. 에이전트의 프롬프트에는 summary와 whenToUse만 들어가고 본문은 필요할 때 불러온다
export type LibraryItem = {
  kind: 'skill' | 'plugin'
  name: string
  summary: string
  whenToUse?: string
  entry: string // 항목 폴더 안에서 본문 파일의 경로
  items: { name: string; kind: 'skill' | 'command'; summary: string; entry: string }[] // 플러그인 안의 스킬과 명령
  installedAt: number
  source: string // 설치할 때 고른 폴더
}
export type EffortChoice = { value: string; displayName: string }
export type ModelChoice = { value: string; displayName: string; supportsAutoMode: boolean; resolvedModel?: string; effortChoices?: EffortChoice[]; supportsFastMode?: boolean }
// 하위 에이전트 세션 하나. 부모 세션의 작업으로 실행 중이거나 이미 끝났다
export type SubagentRun = {
  key: string; sessionId: string | null; title: string; agent: string; state: SessionState; startedAt: number; endedAt?: number
  turnLive?: import('./turn-tokens').TurnLive
  turnUsage?: import('./turn-tokens').TurnTokens | null
  turnUsageInterim?: boolean
}

export type FollowupAction = 'retry' | 'resend' | 'pause' | 'resume' | 'now' | 'remove' | 'edit'
export type QueuedMessage = { backup?: 'saving' | 'saved' | 'failed'; issue?: string; id: string; preview: string; images: number; effort: string | null }
export type Outbox = { items: QueuedMessage[]; paused?: string; delivering?: string; interrupting?: string }
export type Origin = { key: string; sessionId: string | null; title: string; kind: 'fork' | 'aside'; questions: number; clipped: boolean; attachments: number }
export type SessionView = {
  health?: import('./session-health').SessionHealth
  origin?: Origin
  outbox?: Outbox
  checkpoints?: { id: string; count: number; undo: boolean; reason?: string; team?: boolean }[]
  teamId?: string
  teamRole?: 'lead' | 'worker' | 'reviewer'
  workerEndedAt?: number // 원본 대화를 다시 열 수 있는 종료된 담당자
  teamResult?: { status: 'done' | 'failed' | 'canceled'; text: string }
  imageInput?: boolean // ACP 초기화 전에는 미정. false면 메시지에 임시 파일 경로를 붙인다.
  subagent?: boolean
  parentKey?: string // 하위 에이전트 세션을 띄운 부모 세션
  subagents?: SubagentRun[] // 이 세션이 띄운 하위 에이전트 세션. 실행 중이면 state가 running·requires_action이다
  key: string // 이 앱 실행 동안의 식별자. 지난 세션은 sessionId, 새 세션은 `new:<uuid>`
  sessionId: string | null
  agent: string // CLAUDE 또는 ACP 에이전트의 id
  provider: string | null // Claude 세션이 모델을 부르는 프로바이더의 id. ACP 에이전트는 null
  dir: string
  workspace?: string // 워크트리 세션이 묶이는 작업공간. 없으면 dir과 같다
  worktree?: WorktreeRef
  title: string
  state: SessionState
  entries: Entry[]
  streamingText: string // 아직 끝나지 않은 응답 글
  summary: SessionSummary
  tasks: BgTask[]
  pending: PendingRequest[]
  git: GitInfo | null
  model: string | null
  effort: string | null
  effortChoices: EffortChoice[]
  permissionMode: string | null // null이면 설정의 기본 모드
  turnPermissionMode?: string | null // 변경이 다음 작업부터 적용될 때, 현재 작업에 남아 있는 권한
  changingMode?: boolean
  permissionChoices?: PermissionModeChoice[] // 현재 연결에서 선택할 수 있는 권한
  planMode?: boolean // ACP 에이전트가 계획 모드를 지원하는지
  fastMode?: boolean // Claude Code 패스트 모드. 모델이 지원할 때만 쓴다
  contextPercent: number | null
  contextTokens?: { used: number; limit: number | null } | null // 누적 사용량이나 자동 압축 기준과 구분
  contextReport?: { turn?: string; at: number } | null
  turnId?: string // 지금 측정하는 사용자 메시지
  turnLive?: import('./turn-tokens').TurnLive
  turnUsage?: import('./turn-tokens').TurnTokens | null // CLI가 보고한 이번 요청만. 화면 추정치는 저장하지 않는다.
  turnUsageInterim?: boolean // usage_update의 마지막 중간 보고. 응답 종료 시 확정치가 없는 CLI가 있다.
  turnStartedAt?: number // 지금 차례를 시작한 때. 실행 중에 걸린 시간을 보인다
  compacting?: boolean // 지금 대화를 압축하는 중
  usage: Usage | null // 이 세션이 지금까지 쓴 비용과 토큰(추정). 알려 주지 않는 에이전트는 null
  allowRules: AllowRule[] // 이 세션의 폴더와 에이전트에 저장된 "항상 허용" 규칙
}

export type WwgEvent =
  | { type: 'patch'; key: string; patch: Partial<Omit<SessionView, 'key' | 'entries'>> }
  | { type: 'ops'; key: string; ops: EntryOp[] }
  | { type: 'delta'; key: string; text: string }
  | { type: 'opened'; view: SessionView } // 화면이 열지 않은 세션(예약 실행)이 생겼다. 선택은 바꾸지 않는다
  | { type: 'gone'; key: string; unloaded?: true } // unloaded는 원본을 그대로 두고 화면만 내린 경우
  | { type: 'schedules'; schedules: Schedule[] }
  | { type: 'select'; key: string } // 알림을 눌렀을 때 그 세션을 화면에 연다

export type StoredDraft = {
  id: string; kind: 'session' | 'chat' | 'batch' | 'queued'; effort?: string | null; images?: number; text: string; title: string
  at: number; dir: string; agent: string; session: string | null
}
export type CoralInput = string | null | { source: 'omp' | 'dsh' | 'legacy' }
export type CoralState = { legacy: boolean; omp: boolean; connected: boolean; saved: boolean; models: string[]; error: string }
export interface WwgApi {
  appUpdate(): Promise<import('./app-update').AppUpdate>
  checkAppUpdate(): Promise<void>
  setUpdateChannel(channel: import('./app-update').UpdateChannel): Promise<void>
  downloadAppUpdate(): Promise<void>
  restartForUpdate(): Promise<void>
  onAppUpdate(cb: (state: import('./app-update').AppUpdate) => void): () => void
  storageState(): Promise<import('./storage').StorageState>
  changeStorage(group: import('./storage').RecordGroup, action: import('./storage').StorageAction): Promise<import('./storage').Transfer | undefined>
  migrateProviderKey(id: string): Promise<ProviderState>
  savedDrafts(): Promise<{items: StoredDraft[]; failed: boolean}>
  writeDraft(input: StoredDraft, retry?: boolean): Promise<void>
  imageConnection(): Promise<import('./image-generation').ImageStatus>
  desk(action: import('./desk').DeskAction): Promise<import('./desk').DeskSnapshot>
  openTeamMember(id: string): Promise<SessionView>
  teamHistory(id: string): Promise<import('./desk').Job[]>
  teamPlan(input: import('./desk').TeamPlanInput): Promise<import('./desk').TeamPlan>
  deskPicture(jobId: string, fileId: string): Promise<string>
  deskFiles(): Promise<import('./desk').DeskFile[]>
  onDesk(cb: (active: number) => void): () => void
  revealLink(key: string, ref: string): Promise<import('./links').RevealResult>
  importPicture(input: string | Uint8Array, mode: 'view' | 'attach' | 'file'): Promise<import('./image-import').ImageImport>
  picture(key: string, ref: string, manual?: boolean | 'thumbnail', entryId?: string): Promise<import('./pictures').PreviewReply>
  awakeMode(): Promise<import('./multi').SleepMode>
  onAwake(cb: (mode: import('./multi').SleepMode) => void): () => void
  diagnostics(): Promise<import('./diagnostics').Diagnostic[]>
  clearDiagnostics(): Promise<void>
  workspaces(): Promise<string[]>
  addWorkspace(): Promise<string[]> // 폴더 선택 창. 취소하면 기존 목록
  removeWorkspace(dir: string): Promise<string[]>
  openWorkspace(dir: string): Promise<void> // Finder에서 연다
  sessions(dir: string): Promise<SessionMeta[]>
  cliInventory(search?: string): Promise<CliInventory>
  revealCli(id: string): Promise<void>
  cliActivity(): Promise<CliActivity>
  manageCli(...request: CliRequest): Promise<CliActivity>
  agentSettings(): Promise<AgentSettings[]>
  saveAgent(input: AgentInput): Promise<boolean>
  setAgentEnabled(id: string | string[], enabled: boolean): Promise<void>
  removeAgent(id: string): Promise<void>
  agents(): Promise<AgentChoice[]> // 첫 항목이 Claude
  open(dir: string, sessionId: string | null, agent?: string, options?: OpenOptions): Promise<SessionView> // agent와 options는 새 세션에만 쓴다
  openSubagent(input: SubagentOpen): Promise<SessionView>
  stageImage(bytes: Uint8Array): Promise<string>
  discardImages(ids: string[]): Promise<void>
  followup(key: string, id: string, action: FollowupAction): Promise<{ text: string; effort: string | null } | null>
  send(key: string, text: string, images?: ImageInput[] | { tokens: string[] }, effort?: string | null, cooperation?: TeamSettings): Promise<boolean> // 확인 창에서 취소하면 false. CLI에 맞춰 이미지 블록 또는 첨부 파일로 전달한다
  pathForFile(file: File): string // 끌어 놓은 파일의 경로. 메인 프로세스를 거치지 않는다
  interrupt(key: string): Promise<void>
  reconnect(key: string): Promise<void>
  unloadWorkers(keys: string[]): Promise<void>
  processSample(key: string): Promise<import('./session-health').ProcessSample | null>
  answer(key: string, requestId: string, answer: RequestAnswer): Promise<void>
  removeAllowRule(key: string, ruleId: string): Promise<void> // 그 세션의 폴더와 에이전트에 있는 규칙만 지운다
  models(key: string): Promise<ModelChoice[]>
  setModel(key: string, model: string): Promise<void>
  setEffort(key: string, effort: string | null): Promise<void>
  setPermissionMode(key: string, mode: PermissionModeChoice): Promise<void>
  setFastMode(key: string, enabled: boolean): Promise<void>
  providers(): Promise<ProviderState>
  saveProvider(input: ProviderInput): Promise<ProviderState> // 키는 연결한 하네스에 저장하고 다시 내주지 않는다
  removeProvider(id: string): Promise<ProviderState>
  setFolderProvider(dir: string, id: string): Promise<ProviderState> // 그 폴더에서 새로 여는 Claude 세션의 기본값
  setProvider(key: string, id: string): Promise<void> // 쉬고 있는 Claude 세션의 프로바이더를 바꾼다
  setAgent(key: string, agent: string): Promise<void> // 아직 대화가 없는 새 세션을 다른 CLI로 바꾼다
  removeWorktree(key: string): Promise<string | null> // 확인 창에서 취소하면 null, 지우면 결과 한 줄
  mergeWorktree(key: string): Promise<string | null> // 원래 폴더의 브랜치에 합친다. 취소하면 null
  pushWorktree(key: string): Promise<string | null> // 브랜치를 원격에 보낸다. 취소하면 null
  rewindFiles(key: string, entryId: string): Promise<string | null> // 그 사용자 글을 보내기 전의 파일 상태로 되돌린다. 취소하면 null
  look: Look // 창을 띄울 때의 테마와 밝기. 첫 화면부터 그 색으로 그리려고 미리 받는다
  setLook(look: Look): Promise<Look>
  compactSettings(): Promise<CompactSettings>
  setCompactSettings(settings: CompactSettings): Promise<CompactSettings> // 범위를 벗어나면 거절한다
  setBadge(count: number): Promise<void> // Dock 아이콘에 확인할 세션 수를 적는다
  cliModels(cli: string, force: boolean): Promise<ModelChoice[]>
  modelSettings(): Promise<ModelSettings>
  setModelSettings(settings: ModelSettings): Promise<ModelSettings>
  multiSettings(): Promise<MultiSettings> // 알림 수준, 상태 묶음, 기본 워크트리, 자동 보관
  setMultiSettings(settings: MultiSettings): Promise<MultiSettings>
  subagentSettings(): Promise<SubagentSettings>
  setSubagentSettings(settings: SubagentSettings): Promise<SubagentSettings>
  fork(key: string, entryId: string, mode?: 'aside'): Promise<{ view: SessionView; text: string }> // 그 글 앞까지의 대화로 새 세션을 연다. text는 입력창에 채울 글
  renameSession(sessionId: string, title: string): Promise<void>
  archiveSession(sessionId: string): Promise<void> // 목록에서 숨긴다. 14일 뒤 기록까지 지운다
  archived(): Promise<Archived[]>
  restoreSession(sessionId: string): Promise<Archived[]>
  deleteSession(sessionId: string): Promise<boolean> // 기록 파일을 지운다. 확인 창에서 취소하면 false
  schedules(): Promise<Schedule[]>
  addSchedule(input: ScheduleInput): Promise<Schedule[]>
  removeSchedule(id: string): Promise<Schedule[]>
  setScheduleEnabled(id: string, enabled: boolean): Promise<Schedule[]>
  runScheduleNow(id: string): Promise<Schedule[]>
  library(): Promise<LibraryItem[]>
  installLibrary(): Promise<LibraryItem[] | null> // 폴더 선택 창. 취소하면 null
  removeLibrary(name: string): Promise<LibraryItem[]>
  coralState(): Promise<CoralState>
  coralConnect(key: CoralInput): Promise<CoralState>
  quotaEnabled(id: string, enabled: boolean): Promise<void>
  limits(force?: boolean): Promise<CliLimits[]> // CLI별 구독 한도가 얼마나 남았는지. force면 새로 읽는다
  usage(): Promise<UsageReport> // 폴더별, 프로바이더별 오늘과 이번 달 합계
  diff(key: string, path: string): Promise<FileDiff> // 세션 폴더에서 변경된 파일 하나의 diff
  onEvent(cb: (e: WwgEvent) => void): () => void // 구독 해제 함수를 돌려준다
}
