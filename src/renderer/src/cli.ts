import { commandText, type AgentSettings } from '../../shared/agents'
import { LOGIN_PROVIDER, type ProviderView } from '../../shared/providers'
import { CLAUDE, type AgentChoice, type SessionView, type WwgApi } from '../../shared/types'
import { errorText } from './chatLogic'

// "사용 CLI" 선택 상자의 한 줄. Claude Code는 연결(로그인, API 키, Bedrock 등)마다 한 줄이고, 다른 CLI는 자기 로그인을 쓰므로 하나씩이다
export type CliChoice = { value: string; label: string; agent: string; provider: string | null }

export function cliChoices(agents: AgentChoice[], providers: ProviderView[]): CliChoice[] {
  return [
    ...providers.map((p) => ({ value: `${CLAUDE}:${p.id}`, label: p.id === LOGIN_PROVIDER ? 'Claude Code' : `Claude Code · ${p.name}`, agent: CLAUDE, provider: p.id })),
    ...agents.filter((a) => a.id !== CLAUDE).map((a) => ({ value: a.id, label: a.name, agent: a.id, provider: null })),
  ]
}

export const cliValue = (view: Pick<SessionView, 'agent' | 'provider'>): string => (view.agent === CLAUDE ? `${CLAUDE}:${view.provider ?? LOGIN_PROVIDER}` : view.agent)

export type ConnectionResult = { text: string; login?: string; failed?: boolean }

export async function checkConnection(cli: Pick<AgentSettings, 'id' | 'command' | 'login'>, read: WwgApi['cliModels']): Promise<ConnectionResult> {
  try {
    const models = await read(cli.id, true)
    return { text: models.length ? `연결됨 · 모델 ${models.length}개` : '연결됨 · 이 CLI는 모델 선택 목록을 제공하지 않습니다.' }
  } catch (err) {
    const message = errorText(err)
    if (message.startsWith('로그인이 필요합니다')) {
      return { text: '로그인이 필요합니다. 터미널에서 다음 명령을 한 번 실행해 로그인하세요.', login: cli.login ?? commandText({ command: cli.command, args: [] }) }
    }
    return { failed: true, text: message === '시간 초과' ? message : `연결 실패 · ${message}` }
  }
}
