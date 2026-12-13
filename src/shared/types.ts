export type SessionState = 'running' | 'requires_action' | 'idle' | 'error'
export type PermissionModeChoice = 'default' | 'acceptEdits' | 'plan' | 'auto'

export type Entry =
  | { kind: 'user'; id: string; text: string }
  | { kind: 'assistant'; id: string; text: string }
  | { kind: 'tool'; id: string; name: string; input: unknown; result?: string; isError?: boolean }
  | { kind: 'error'; id: string; text: string }

export type EntryOp =
  | { op: 'add'; entry: Entry }
  | { op: 'result'; toolId: string; result: string; isError: boolean }

export type Todo = { content: string; status: 'pending' | 'in_progress' | 'completed'; activeForm?: string }
export type SessionSummary = { goal: string | null; todos: Todo[]; todoDone: number; todoTotal: number }
export type BgTask = { id: string; description: string; kind: string; status: 'running' | 'completed' | 'failed' | 'stopped' }

export type FileChange = { path: string; added: number | null; deleted: number | null }
export type GitInfo = { isRepo: boolean; branch: string | null; changes: FileChange[] }

export type Question = { question: string; header: string; options: { label: string; description: string }[]; multiSelect: boolean }
export type PendingRequest =
  | { id: string; kind: 'permission'; toolName: string; input: Record<string, unknown> }
  | { id: string; kind: 'question'; questions: Question[] }
export type RequestAnswer =
  | { kind: 'allow' }
  | { kind: 'deny' }
  | { kind: 'answers'; answers: Record<string, string | string[]> }

export const CLAUDE = 'claude' // 기본 에이전트의 id. 그 밖의 id는 ACP로 붙는 에이전트다
export type AgentChoice = { id: string; name: string }
// dir은 세션이 도는 폴더다. 워크트리 세션은 워크트리 안의 폴더이고, 목록에서는 원래 작업공간 아래에 묶인다
export type WorktreeRef = { path: string; branch: string }
export type SessionMeta = { sessionId: string; dir: string; title: string; lastModified: number; agent: string; worktree?: WorktreeRef }
export type OpenOptions = { worktree?: boolean } // 새 세션에만 쓴다. worktree면 작업공간의 HEAD에서 새 브랜치와 워크트리를 만든다

// 예약 실행. 시각은 이 Mac의 지역 시간으로 계산한다
export type Repeat = { kind: 'once'; at: number } | { kind: 'daily'; time: string } | { kind: 'interval'; minutes: number }
export type ScheduleInput = { workspace: string; agent: string; prompt: string; repeat: Repeat; worktree: boolean }
export type Schedule = ScheduleInput & { id: string; enabled: boolean; nextRun: number | null; lastRun: number | null; lastResult: string | null }
export type ModelChoice = { value: string; displayName: string; supportsAutoMode: boolean }

export type SessionView = {
  key: string // 이 앱 실행 동안의 식별자. 지난 세션은 sessionId, 새 세션은 `new:<uuid>`
  sessionId: string | null
  agent: string // CLAUDE 또는 ACP 에이전트의 id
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
  permissionMode: string | null // null이면 설정의 기본 모드
  contextPercent: number | null
}

export type WwgEvent =
  | { type: 'patch'; key: string; patch: Partial<Omit<SessionView, 'key' | 'entries'>> }
  | { type: 'ops'; key: string; ops: EntryOp[] }
  | { type: 'delta'; key: string; text: string }
  | { type: 'opened'; view: SessionView } // 화면이 열지 않은 세션(예약 실행)이 생겼다. 선택은 바꾸지 않는다
  | { type: 'gone'; key: string } // 워크트리를 지워서 더 열 수 없는 세션
  | { type: 'schedules'; schedules: Schedule[] }

export interface WwgApi {
  workspaces(): Promise<string[]>
  addWorkspace(): Promise<string[]> // 폴더 선택 창. 취소하면 기존 목록
  removeWorkspace(dir: string): Promise<string[]>
  sessions(dir: string): Promise<SessionMeta[]>
  agents(): Promise<AgentChoice[]> // 첫 항목이 Claude
  open(dir: string, sessionId: string | null, agent?: string, options?: OpenOptions): Promise<SessionView> // agent와 options는 새 세션에만 쓴다
  send(key: string, text: string): Promise<boolean> // 확인 창에서 취소하면 false
  interrupt(key: string): Promise<void>
  answer(key: string, requestId: string, answer: RequestAnswer): Promise<void>
  models(key: string): Promise<ModelChoice[]>
  setModel(key: string, model: string): Promise<void>
  setPermissionMode(key: string, mode: PermissionModeChoice): Promise<void>
  removeWorktree(key: string): Promise<string | null> // 확인 창에서 취소하면 null, 지우면 결과 한 줄
  schedules(): Promise<Schedule[]>
  addSchedule(input: ScheduleInput): Promise<Schedule[]>
  removeSchedule(id: string): Promise<Schedule[]>
  setScheduleEnabled(id: string, enabled: boolean): Promise<Schedule[]>
  runScheduleNow(id: string): Promise<Schedule[]>
  onEvent(cb: (e: WwgEvent) => void): () => void // 구독 해제 함수를 돌려준다
}
