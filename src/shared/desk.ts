import { IMAGE, type GenerationRequest, type ImageUsage } from './image-generation'
export const DESKTOP = '@desktop'
export type Receiver = typeof DESKTOP
export const receiver = (id: string): id is Receiver => id === DESKTOP
export type ChatAgent = Receiver | typeof IMAGE
export const chatAgent = (id: string): id is ChatAgent => id === IMAGE || receiver(id)
export type Role = { id: string; name: string; instructions: string; agent: string; model: string; effort: string }
export type TeamSlot = 'build' | 'review' | 'test'
export const WORKERS = { worker: '워커', front: '프론트 워커', heavy: '헤비 워커', writer: '라이터' } as const
export type WorkerKind = keyof typeof WORKERS
export type Assignment = {
  id: number; kind: WorkerKind; title: string; task: string; scope: string[]; writes?: string[]
  // after 중 WWG가 수정 범위 충돌 때문에 추가한 번호만 따로 기록한다.
  after: number[]; conflicts?: number[]
}
export const writePaths = (task: Assignment) => task.writes ?? task.scope
export const prerequisites = (task: Assignment) => task.after.filter(id => !task.conflicts?.includes(id))
export const MAX_ASSIGNMENTS = 6
export const MAX_WORKERS = 4
export type TeamRouting = {
  parallel: number
  front: Role; heavy: Role; writer: Role; advisor?: Role
  fallback?: Pick<Role, 'agent' | 'model' | 'effort'>
}
export const teamSlots = (routing?: TeamRouting) => Math.max(2, routing?.parallel ?? 1)
export type TeamBoard = { parallel: number; tasks: Assignment[]; notice?: string; inspect?: boolean }
// 협업 수준. 검증 단계와 재수정 한도, 구현 전 계획 검토 여부를 정한다
export type TeamLevel = 'quick' | 'standard' | 'thorough'
export const TEAM_LEVELS: Record<TeamLevel, { name: string; summary: string; checks: ('review' | 'test')[]; planCheck: boolean; minLimit: number; maxLimit: number; defaultLimit: number }> = {
  quick: { name: '빠름', summary: '구현 후 테스트만 확인합니다. 코드 검토와 재수정은 하지 않습니다.', checks: ['test'], planCheck: false, minLimit: 0, maxLimit: 0, defaultLimit: 0 },
  standard: { name: '표준', summary: '구현 후 코드 검토와 테스트를 각각 진행하고, 필요하면 재수정합니다.', checks: ['review', 'test'], planCheck: false, minLimit: 0, maxLimit: 2, defaultLimit: 1 },
  thorough: { name: '정밀', summary: '구현 전 계획을 검토하고, 구현 후 코드 검토·테스트와 재수정을 반복합니다.', checks: ['review', 'test'], planCheck: true, minLimit: 0, maxLimit: 2, defaultLimit: 2 },
}
export const TEAM_LEVEL_ORDER: TeamLevel[] = ['quick', 'standard', 'thorough']
export function teamLimit(level: TeamLevel, limit: number): number {
  const spec = TEAM_LEVELS[level]
  const value = Number.isFinite(limit) ? Math.round(limit) : spec.defaultLimit
  return Math.min(spec.maxLimit, Math.max(spec.minLimit, value))
}
export function teamRequestCount(level: TeamLevel, limit: number): number {
  const spec = TEAM_LEVELS[level]
  return 1 + (spec.planCheck ? 1 : 0) + 1 + spec.checks.length + teamLimit(level, limit) * (1 + spec.checks.length) + 1
}
// AI가 제안한 팀 구성. 세 역할의 이름·지침과 CLI·모델·추론 강도를 담는다
export type TeamPlan = { summary: string; limit: number; build: Role; review: Role; test: Role }
export type TeamPlanInput = { key: string; prompt: string; level?: TeamLevel }
export type DesktopStatus = {
  installed: boolean; running: boolean; enabled: boolean; registered: boolean
  lastContact: number; lastPoll: number; issue: string
}
export const STAGES = { plan: '설계', check: '계획 검토', inspect: '조사', build: '구현', review: '코드 검토', test: '테스트', fix: '재수정', report: '결과 정리' }
export type Stage = keyof typeof STAGES
export type TeamStep = { stage: Stage; round: number; taskId?: number; fallback?: boolean }
export type Verdict = 'pass' | 'fix' | 'blocked'
export const OUTCOMES = { pass: '검토·테스트 통과', fix: '추가 수정 필요', blocked: '판정 확인 필요' }
export function outcomeLabel(outcome: Verdict, board?: TeamBoard, level?: TeamLevel) {
  if (outcome !== 'pass') return OUTCOMES[outcome]
  if (board?.inspect) return '조사·교차 검토 완료'
  return level === 'quick' ? '테스트 통과' : OUTCOMES.pass
}
export const stageLabel = (stage: Stage, board?: TeamBoard) =>
  board?.inspect && stage === 'review' ? '근거 교차 검토' :
    board && !board.inspect && stage === 'inspect' ? '수정 범위 확인' : STAGES[stage]
export type TeamInput = {
  key: string; prompt: string; build: string; review: string; test: string; limit: number; level?: TeamLevel
  roles?: Record<TeamSlot, Role> // AI가 정한 역할을 그대로 쓴다. 없으면 build/review/test id로 설정의 역할을 찾는다
  routing?: TeamRouting
}
export const MAX_JOBS = 6
export const FILE_LIMIT = 8 * 1024 * 1024
export const STATUSES = {
  queued: '수신 대기', starting: '준비 중', running: '진행 중', waiting: '답변 필요',
  done: '완료', canceled: '취소됨', failed: '실패', stale: '응답 없음',
}
export type JobStatus = keyof typeof STATUSES
export const ended = (s: JobStatus) => ['done', 'canceled', 'failed', 'stale'].includes(s)
export type DeskFile = { id: string; name: string; size: number }
export type JobInput = {
  role?: string; agent: string; prompt: string; model: string; effort: string; environment: string; worktree: boolean; files: string[]
}
export type Update = { at: number; kind: 'progress' | 'question' | 'answer' | 'extra' | 'cancel'; text: string }
export type Job = Omit<JobInput, 'files'> & {
  id: string; group: string; dir: string; created: number; updated: number; status: JobStatus
  team?: TeamStep & { limit: number; level?: TeamLevel; outcome?: Verdict; board?: TeamBoard; decisionId?: string }
  step?: TeamStep & { verdict?: Verdict; turnId?: string; meter?: import('./team-activity').TeamMeter }
  imageUsage?: ImageUsage
  thread?: string; source: 'app' | 'desktop'; roleName?: string; roleInstructions?: string; key?: string; sessionId?: string; usedModel?: string; usedEffort?: string
  files: DeskFile[]; artifacts: DeskFile[]; updates: Update[]; answer: string; error: string
}
// 오래된 협업은 요약만 전달한다. 사용자가 펼칠 때만 작업 본문과 답변을 불러온다.
export type TeamReceipt = Pick<Job,'id' | 'key' | 'sessionId' | 'agent' | 'dir' | 'worktree' | 'status' | 'created' | 'updated'> & {
  decisionId:string; count:number; summary:string; output?:string
}
export function teamReceipt(root: Job): TeamReceipt | undefined {
  const team = root.team
  if (!team?.decisionId || !team.board || !ended(root.status)) return
  return {
    id:root.id, key:root.key, sessionId:root.sessionId, agent:root.agent,dir:root.dir,worktree:root.worktree,
    created:root.created, updated:root.updated, status:root.status,
    decisionId:team.decisionId, count:team.board.tasks.length,
    summary:team.outcome ? outcomeLabel(team.outcome,team.board,team.level) : STATUSES[root.status],
  }
}
export type DeskSnapshot = {
  earlier?: TeamReceipt[]
  jobs: Job[]; active: number; roles: Role[]; desktop: DesktopStatus
}
export type DeskAction =
  | GenerationRequest
  | ({ type: 'team' } & TeamInput)
  | { type: 'roles'; roles: Role[] }
  | { type: 'desktop'; operation: 'connect' | 'stop' | 'remove' | 'check' }
  | { type: 'list' }
  | { type: 'chat'; agent: Receiver; thread?: string; text: string; files: string[]; uploads?: ({ name: string; bytes: Uint8Array } | { name: string; token: string })[] }
  | { type: 'submit'; dir: string; rows: JobInput[] }
  | { type: 'cancel' | 'remove'; id: string }
  | { type: 'extra' | 'answer'; id: string; text: string }
  | { type: 'save'; id: string; file: string }
export const DESKTOP_GUIDE = [
  'WWG 작업을 처리해 주세요. get_current_user로 연결을 확인하고 poll_tasks(wait_seconds=20)로 작업과 제어 메시지를 받으세요.',
  'conversation_id가 있으면 해당 대화의 recent_messages만 배경으로 사용하세요. 다른 대화의 요청과 섞지 마세요.',
  '같은 batch_id의 new_tasks는 각각 별도의 하위 에이전트에 맡겨 병렬로 진행하세요. role과 role_instructions를 반영하고 작업별 prompt와 파일을 서로 섞지 마세요.',
  'model, reasoning_effort, environment가 auto면 직접 선택하세요. 하위 에이전트를 사용할 수 없거나 설정을 바꾸면 report_progress로 실제 처리 방식을 알려 주세요.',
  '요청한 작업을 독립적으로 처리하고 실제 사용한 모델과 추론 수준만 used_model, used_effort로 알려 주세요. 환경 설정을 적용할 수 없으면 알려 주세요.',
  '작업을 받으면 즉시 report_progress를 호출하고 진행 중에는 10분 이내에 갱신하세요. attached_files는 download_attached_file로 읽으세요.',
  '질문은 ask_followup을 사용하고 control_events의 answer와 extra를 반영하세요. cancel이면 멈추세요. 처리한 control_events의 id를 다음 poll_tasks의 ack에 넣으세요.',
  '완성한 파일은 upload_artifact로 돌려주고 각 작업을 reply_to_app으로 마쳐 주세요. 한 작업이 끝나도 다른 작업의 질문과 취소를 계속 확인하세요. 이번 묶음이 모두 끝나면 대기를 종료하세요.',
].join('\n')
