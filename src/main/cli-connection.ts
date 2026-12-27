import { commandText, type AgentSettings } from '../shared/agents'
import { validModelList, type CliCheck } from '../shared/cli'
import type { WwgApi } from '../shared/types'
import { cliErrorCause } from '../shared/diagnostics'
import { AUTH_REQUIRED } from './acp'
import type { CliAuth } from './cli-auth'
import { redactCredentials } from './redact'

type Result = Omit<CliCheck, 'checkedAt'>
type Cli = Pick<AgentSettings, 'id' | 'command' | 'login'>

// 인증 거절이면 null을 반환한다. 오류 원문에는 명령 인자, 인증 헤더, 계정 정보가 섞인다.
function connectionFailure(error: unknown): string | null {
  const detail = error && typeof error === 'object' ? error as Record<string, unknown> : {}
  const raw = (typeof error === 'string' ? error : typeof detail.message === 'string' ? detail.message : '').trim()
  switch (cliErrorCause(error, AUTH_REQUIRED)) {
    case 'auth': return null
    case 'timeout': return '시간 초과'
    case 'quota': return '사용 한도에 도달했습니다. 잠시 후 다시 확인하세요.'
    case 'network': return '네트워크나 서비스에 연결하지 못했습니다. 잠시 후 다시 확인하세요.'
    case 'access': return '접근이 거부되었습니다. 실행 권한과 계정 권한을 확인하세요.'
    case 'missing': return '실행 파일을 찾지 못했습니다. 설치 경로를 확인하세요.'
    case 'stopped': return '연결 응답을 받기 전에 CLI가 종료되었습니다.'
  }
  const masked = redactCredentials(raw)
  if (/^(?:API_KEY|AUTH_TOKEN|ACCESS_TOKEN)=••••$/i.test(masked)) return masked
  return 'CLI 응답 오류로 연결을 확인하지 못했습니다.'
}

// 모델 목록을 새로 받는 것은 CLI의 응답 여부만 증명한다. 인증은 별도 상태 명령이나 명시적 거절로 확인한다.
export async function checkConnection(cli: Cli, read: WwgApi['cliModels'], auth: CliAuth = { auth: 'unknown' }): Promise<Result> {
  const login = () => cli.login ?? commandText({ command: cli.command, args: [] })
  try {
    const models = await read(cli.id, true)
    if (!validModelList(models)) {
      return { ...auth, state: 'failed', message: 'CLI의 모델 목록 응답을 확인할 수 없습니다.' }
    }
    const modelCount = models.length
    if (auth.auth === 'login') {
      return { ...auth, state: 'login', modelCount, login: login(), message: 'CLI가 응답했지만 로그인이 필요합니다.' }
    }
    return { ...auth, state: 'connected', modelCount, message: modelCount ? `모델 ${modelCount}개` : '이 CLI는 모델 선택 목록을 제공하지 않습니다.' }
  } catch (err) {
    const message = connectionFailure(err)
    if (message) return { ...auth, state: 'failed', message }
    const authMessage = auth.auth === 'authenticated'
      ? '로컬 인증 정보가 있지만 연결 과정에서 다시 인증을 요청했습니다.'
      : 'CLI가 인증을 요청했습니다.'
    return { state: 'login', auth: 'login', authMessage, message: '터미널에서 다음 명령을 실행해 로그인하세요.', login: login() }
  }
}
