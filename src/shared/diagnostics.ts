// 진단에는 시각과 정해진 분류만 남긴다. 오류 원문에는 대화, 파일 경로와 비밀값이 섞일 수 있다.
import { imageCauses, type ImageIssue } from './image-import'

export const causes = {
  ...imageCauses,
  auth: ['인증 필요', '터미널에서 해당 CLI에 로그인하거나 설정에서 연결 정보를 확인하세요.'],
  quota: ['사용 한도 도달', '사용량에서 한도 초기화 시간을 확인하거나 다른 CLI로 전환하세요.'],
  missing: ['명령 또는 파일 없음', 'CLI 설치 위치와 작업 폴더를 확인한 뒤 사용 CLI에서 다시 확인하세요.'],
  timeout: ['응답 시간 초과', 'CLI가 터미널 입력을 기다리는지 확인하고 연결을 다시 검사하세요.'],
  network: ['네트워크 연결 실패', '인터넷과 프록시 설정을 확인한 뒤 다시 시도하세요.'],
  access: ['접근 거부', '작업 폴더의 읽기·쓰기 권한을 확인하세요.'],
  resume: ['세션 재개 실패', 'CLI에서 기존 세션을 확인하거나 같은 폴더에서 새 세션을 여세요.'],
  stopped: ['프로세스 종료', '터미널에서 CLI의 실행 상태를 확인한 뒤 세션에서 다시 시도하세요.'],
  other: ['요청 실패', '해당 세션이나 설정에 표시된 오류 내용을 확인하세요.'],
} as const
export const areas = { image: '이미지 가져오기', session: '대화', models: '모델·연결', open: '세션 열기', git: 'Git', settings: '설정', app: '앱' }
export type Diagnostic = { at: number; area: keyof typeof areas; cause: keyof typeof causes }

const acpExit = /^[^\r\n]+ 프로세스가 끝났습니다 \(code (?:-?\d+|null)\)(?:\r?\n|$)/
const loginRequired = /^(?:error:\s*)?(?:unauthorized|unauthenticated|(?:authentication|login|sign[- ]in) (?:required|failed)|(?:you are )?not (?:logged|signed) in|please (?:log|sign) in|invalid (?:api key|credentials)|(?:access |refresh )?token (?:has )?expired|expired (?:access |refresh )?token)\b/i
function authFailure(line: string) {
  // 'required: no'는 상태 플래그지만 'Not logged in: no credentials'는 명시적인 거절이다.
  if (/(?:[:=?]\s*|\brequired\s+)(?:false|no(?![ \t]+[a-z])|0)\b|\bif (?:needed|required|necessary)\b/i.test(line)) return false
  if (/^(?:error:\s*)?please (?:log|sign) in(?: again)? if\b/i.test(line)) return false
  return loginRequired.test(line) || /^(?:로그인|인증)(?:이)? (?:필요(?:합니다)?|실패)(?:\s|\(|[.!]|$)/.test(line)
}

function httpCause(code?: string): Diagnostic['cause'] | undefined {
  if (code === '401' || code === 'AUTH_REQUIRED') return 'auth'
  if (code === '403') return 'access'
  if (code === '429') return 'quota'
  if (code === '408' || code === '504') return 'timeout'
  if (code && /^5\d\d$/.test(code)) return 'network'
}

// 프록시 연결 성공(200)이나 100 Continue 뒤에 실제 요청의 상태가 이어질 수 있다.
function firstHttpFailure(message: string, pattern: RegExp) {
  for (const match of message.matchAll(pattern)) {
    const cause = httpCause(match[1])
    if (cause) return cause
  }
}

// 연결 확인, 오류 안내와 대기열이 서로 다르게 판단하지 않도록 같은 근거를 쓴다.
// 종료 코드·소요 시간·토큰 수와 요청 번호는 HTTP 응답 코드가 아니다.
export function cliCause(raw: string, code?: string): Diagnostic['cause'] {
  const text = raw.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').trim()
  const exited = acpExit.test(text)
  const message = text.replace(acpExit, '').trim()
  const http = httpCause(code) ??
    firstHttpFailure(message, /\b(?:HTTP(?:\/[\d.]+)?|status(?: code)?|API error)\s*[:=]?\s*(\d{3})\b(?![.,]\d|[ \t]+(?:ms|msec|milliseconds?|s|seconds?|tokens?|models?|items?|bytes?)\b)/gi) ??
    firstHttpFailure(message, /^(?:error:\s*)?(\d{3})(?:$|\s+(?:unauthorized|forbidden|too many requests|internal server error|bad gateway|service unavailable|gateway timeout)\b)/gim)
  if (http) return http
  const detail = (code ?? '') + ' ' + message
  if (/시간 초과|timed? ?out|timeout/i.test(detail)) return 'timeout'
  if (/ECONN|ENETUNREACH|EAI_AGAIN|ENOTFOUND|fetch failed|network (?:error|is unreachable)|connection (?:reset by peer|refused)|socket hang up|temporarily unavailable|service unavailable/i.test(detail)) return 'network'
  if (/ENOENT|명령을 찾을 수 없|command not found/i.test(detail)) return 'missing'
  if (/EACCES|EPERM|permission denied|forbidden|권한 거절|승인 거절/i.test(detail)) return 'access'
  if (/\b(?:quota|rate[-_ ]?limit|usage[-_ ]?limit|too many requests)\b|hit your .*limit|한도 초과/i.test(detail)) return 'quota'
  if ((exited ? message.split(/\r?\n/) : [message]).some(line => authFailure(line.trim()))) return 'auth'
  if (/session\/(resume|load)|이어 하기|session not found|invalid session id/i.test(message)) return 'resume'
  if (exited || /프로세스가 끝|process exited|exited with|CLI가 종료/i.test(message)) return 'stopped'
  return 'other'
}

// ACP의 JSON-RPC 번호는 음수이고, 실제 HTTP 상태는 data에 따로 실리기도 한다.
// 계정이나 요청 원문이 들어 있는 data를 문자열로 변환하지 않는다.
export function cliHttpStatus(error: Record<string, unknown>) {
  const data = error.data && typeof error.data === 'object' ? error.data as Record<string, unknown> : {}
  for (const value of [error.status, error.statusCode, data.status, data.statusCode, error.code]) {
    if (typeof value !== 'number' && typeof value !== 'string') continue
    const code = String(value)
    if (/^[45]\d\d$/.test(code) && httpCause(code)) return code
  }
}

export function cliErrorCause(error: unknown, authRequired?: number) {
  const detail = error && typeof error === 'object' ? error as Record<string, unknown> : {}
  const text = typeof error === 'string' ? error : typeof detail.message === 'string' ? detail.message : ''
  const code = cliHttpStatus(detail) ?? detail.code ?? detail.status ?? detail.statusCode
  const status = typeof code === 'number' || typeof code === 'string' ? String(code) : undefined
  return cliCause(text, authRequired !== undefined && code === authRequired ? 'AUTH_REQUIRED' : status)
}

export function causeOf(message: string): Diagnostic['cause'] {
  if (Object.hasOwn(imageCauses, message)) return message as ImageIssue
  const cause = cliCause(message)
  // 일부 SDK는 숫자 코드로 바로 시작한다. 진단용 추정은 자동 전송 판단에 쓰지 않는다.
  if (cause === 'other' && /^401\s+(?!(?:ms|s|seconds?|tokens?|models?|items?|bytes?)\b)/i.test(message)) return 'auth'
  return cause
}
