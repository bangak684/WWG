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
  | { id: string; kind: 'permission'; toolName: string; input: Record<string, unknown>; always?: string[] } // always: "항상 허용"을 누르면 저장할 규칙의 이름. 없으면 그 버튼이 없다
  | { id: string; kind: 'question'; questions: Question[] }
export type RequestAnswer =
  | { kind: 'allow' }
  | { kind: 'allowAlways' } // 이번 호출을 허용하고 규칙을 저장한다
  | { kind: 'deny' }
  | { kind: 'answers'; answers: Record<string, string | string[]> }

// "항상 허용" 규칙. 폴더(작업공간)와 에이전트마다 따로 둔다. ruleContent가 null이면 그 도구의 모든 호출이다
export type AllowRule = { id: string; agent: string; dir: string; toolName: string; ruleContent: string | null; createdAt: number }

export const CLAUDE = 'claude' // 기본 에이전트의 id. 그 밖의 id는 ACP로 붙는 에이전트다
export type AgentChoice = { id: string; name: string }
export type SessionMeta = { sessionId: string; dir: string; title: string; lastModified: number; agent: string }
export type ModelChoice = { value: string; displayName: string; supportsAutoMode: boolean }

export type SessionView = {
  key: string // 이 앱 실행 동안의 식별자. 지난 세션은 sessionId, 새 세션은 `new:<uuid>`
  sessionId: string | null
  agent: string // CLAUDE 또는 ACP 에이전트의 id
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
  allowRules: AllowRule[] // 이 세션의 폴더와 에이전트에 저장된 "항상 허용" 규칙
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
  removeAllowRule(key: string, ruleId: string): Promise<void> // 그 세션의 폴더와 에이전트에 있는 규칙만 지운다
  models(key: string): Promise<ModelChoice[]>
  setModel(key: string, model: string): Promise<void>
  setPermissionMode(key: string, mode: PermissionModeChoice): Promise<void>
  onEvent(cb: (e: WwgEvent) => void): () => void // 구독 해제 함수를 돌려준다
}
