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
export function causeOf(message: string): Diagnostic['cause'] {
  if (Object.hasOwn(imageCauses, message)) return message as ImageIssue
  if (/429|quota|rate.?limit|usage.?limit|hit your .*limit|한도 초과/i.test(message)) return 'quota'
  if (/401|unauthorized|invalid.api.key|credentials|authentication|not logged in|로그인[이 ]*필요/i.test(message)) return 'auth'
  if (/시간 초과|timed? ?out|timeout/i.test(message)) return 'timeout'
  if (/ENOENT|명령을 찾을 수 없|command not found/i.test(message)) return 'missing'
  if (/ECONN|ENETUNREACH|EAI_AGAIN|ENOTFOUND|fetch failed|network error/i.test(message)) return 'network'
  if (/EACCES|EPERM|permission denied|403|forbidden/i.test(message)) return 'access'
  if (/session\/(resume|load)|이어 하기|session not found|invalid session id/i.test(message)) return 'resume'
  if (/프로세스가 끝|exited with|CLI가 종료/i.test(message)) return 'stopped'
  return 'other'
}
