import { commandText, type AgentSettings } from '../shared/agents'
import type { CliResult } from '../shared/cli'
import type { WwgApi } from '../shared/types'
import { redactCredentials } from './redact'

// 연결 확인은 저장된 모델 목록을 쓰지 않는다. 상세 오류는 관리 결과로 남기기 전에 가린다.
export async function checkConnection(cli: Pick<AgentSettings, 'id' | 'command' | 'login'>, read: WwgApi['cliModels']): Promise<Omit<CliResult, 'id' | 'name'>> {
  try {
    const models = await read(cli.id, true)
    return { state: 'connected', modelCount: models.length, message: models.length ? `모델 ${models.length}개` : '이 CLI는 모델 선택 목록을 제공하지 않습니다.' }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (message.startsWith('로그인이 필요합니다')) {
      return { state: 'login', message: '터미널에서 다음 명령을 실행해 로그인하세요.', login: cli.login ?? commandText({ command: cli.command, args: [] }) }
    }
    return { state: 'failed', message: redactCredentials(message).slice(0, 500) || '연결하지 못했습니다.' }
  }
}
