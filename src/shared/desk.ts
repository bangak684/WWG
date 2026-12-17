import { IMAGE, type GenerationRequest, type ImageUsage } from './image-generation'
export const DESKTOP = '@desktop'
export type Receiver = typeof DESKTOP
export const receiver = (id: string): id is Receiver => id === DESKTOP
export type ChatAgent = Receiver | typeof IMAGE
export const chatAgent = (id: string): id is ChatAgent => id === IMAGE || receiver(id)
export type Role = { id: string; name: string; instructions: string; agent: string; model: string; effort: string }
export type DesktopStatus = {
  installed: boolean; running: boolean; enabled: boolean; registered: boolean
  lastContact: number; lastPoll: number; issue: string
}
export const STAGES = { plan: '설계', build: '구현', review: '코드 검토', test: '테스트', fix: '재수정', report: '결과 정리' }
export type Stage = keyof typeof STAGES
export type TeamStep = { stage: Stage; round: number }
export type Verdict = 'pass' | 'fix' | 'blocked'
export const OUTCOMES = { pass: '검토·테스트 통과', fix: '추가 수정 필요', blocked: '판정 확인 필요' }
export type TeamInput = { key: string; prompt: string; build: string; review: string; test: string; limit: number }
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
  team?: TeamStep & { limit: number; outcome?: Verdict }
  step?: TeamStep & { verdict?: Verdict }
  imageUsage?: ImageUsage
  thread?: string; source: 'app' | 'desktop'; roleName?: string; roleInstructions?: string; key?: string; sessionId?: string; usedModel?: string; usedEffort?: string
  files: DeskFile[]; artifacts: DeskFile[]; updates: Update[]; answer: string; error: string
}
export type DeskSnapshot = {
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
