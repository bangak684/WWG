import { LOGIN_PROVIDER, type ProviderView } from '../../shared/providers'
import { CLAUDE, type AgentChoice, type SessionView } from '../../shared/types'

// "사용 CLI" 선택 상자의 한 줄. Claude Code는 연결(로그인, API 키, Bedrock 등)마다 한 줄이고, 다른 CLI는 자기 로그인을 쓰므로 하나씩이다
export type CliChoice = { value: string; label: string; agent: string; provider: string | null }

export function cliChoices(agents: AgentChoice[], providers: ProviderView[]): CliChoice[] {
  return [
    ...providers.map((p) => ({ value: `${CLAUDE}:${p.id}`, label: p.id === LOGIN_PROVIDER ? 'Claude Code' : `Claude Code · ${p.name}`, agent: CLAUDE, provider: p.id })),
    ...agents.filter((a) => a.id !== CLAUDE).map((a) => ({ value: a.id, label: a.name, agent: a.id, provider: null })),
  ]
}

export const cliValue = (view: Pick<SessionView, 'agent' | 'provider'>): string => (view.agent === CLAUDE ? `${CLAUDE}:${view.provider ?? LOGIN_PROVIDER}` : view.agent)
