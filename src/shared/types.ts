import type { ProviderInput, ProviderState } from './providers'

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
export type SessionMeta = { sessionId: string; dir: string; title: string; lastModified: number; agent: string }
export type ModelChoice = { value: string; displayName: string; supportsAutoMode: boolean }

export type SessionView = {
  key: string // 이 앱 실행 동안의 식별자. 지난 세션은 sessionId, 새 세션은 `new:<uuid>`
  sessionId: string | null
  agent: string // CLAUDE 또는 ACP 에이전트의 id
  provider: string | null // Claude 세션이 모델을 부르는 프로바이더의 id. ACP 에이전트는 null
  dir: string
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

export interface WwgApi {
  workspaces(): Promise<string[]>
  addWorkspace(): Promise<string[]> // 폴더 선택 창. 취소하면 기존 목록
  removeWorkspace(dir: string): Promise<string[]>
  sessions(dir: string): Promise<SessionMeta[]>
  agents(): Promise<AgentChoice[]> // 첫 항목이 Claude
  open(dir: string, sessionId: string | null, agent?: string): Promise<SessionView> // agent는 새 세션에만 쓴다
  send(key: string, text: string): Promise<boolean> // 확인 창에서 취소하면 false
  interrupt(key: string): Promise<void>
  answer(key: string, requestId: string, answer: RequestAnswer): Promise<void>
  models(key: string): Promise<ModelChoice[]>
  setModel(key: string, model: string): Promise<void>
  setPermissionMode(key: string, mode: PermissionModeChoice): Promise<void>
  providers(): Promise<ProviderState>
  saveProvider(input: ProviderInput): Promise<ProviderState> // 키는 메인 프로세스가 암호화해 두고 다시 내주지 않는다
  removeProvider(id: string): Promise<ProviderState>
  setFolderProvider(dir: string, id: string): Promise<ProviderState> // 그 폴더에서 새로 여는 Claude 세션의 기본값
  setProvider(key: string, id: string): Promise<void> // 쉬고 있는 Claude 세션의 프로바이더를 바꾼다
  onEvent(cb: (e: WwgEvent) => void): () => void // 구독 해제 함수를 돌려준다
}
