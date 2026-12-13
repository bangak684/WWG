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
export type DiffLine = { kind: 'hunk' | 'add' | 'del' | 'ctx' | 'note'; text: string; oldNo: number | null; newNo: number | null }
// gone: 지금은 변경 목록에 없는 경로. folder: 추적되지 않은 폴더(안의 파일을 따로 보여 주지 않는다)
export type FileDiff = { path: string; status: 'text' | 'binary' | 'folder' | 'gone'; lines: DiffLine[]; truncated: boolean }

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
}

export type WwgEvent =
  | { type: 'patch'; key: string; patch: Partial<Omit<SessionView, 'key' | 'entries'>> }
  | { type: 'ops'; key: string; ops: EntryOp[] }
  | { type: 'delta'; key: string; text: string }
  | { type: 'select'; key: string } // 알림을 눌렀을 때 그 세션을 화면에 연다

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
  library(): Promise<LibraryItem[]>
  installLibrary(): Promise<LibraryItem[] | null> // 폴더 선택 창. 취소하면 null
  removeLibrary(name: string): Promise<LibraryItem[]>
  diff(key: string, path: string): Promise<FileDiff> // 세션 폴더에서 변경된 파일 하나의 diff
  onEvent(cb: (e: WwgEvent) => void): () => void // 구독 해제 함수를 돌려준다
}
