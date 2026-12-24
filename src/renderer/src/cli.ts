import { commandText, type AgentSettings } from '../../shared/agents'
import { LOGIN_PROVIDER, type ProviderView } from '../../shared/providers'
import { modelLabel, type ModelSettings } from '../../shared/models'
import { CLAUDE, type AgentChoice, type EffortChoice, type ModelChoice, type SessionView, type WwgApi } from '../../shared/types'
import { errorText, findModel, freshSession } from './chatLogic'
import { hiddenModels, visibleModels } from './models'

// "사용 CLI" 선택 상자의 한 줄. Claude Code는 연결(로그인, API 키, Bedrock 등)마다 한 줄이고, 다른 CLI는 자기 로그인을 쓰므로 하나씩이다
export type CliChoice = { value: string; label: string; agent: string; provider: string | null }

export function cliChoices(agents: AgentChoice[], providers: ProviderView[]): CliChoice[] {
  return [
    ...(agents.some((a) => a.id === CLAUDE) ? providers : []).map((p) => ({ value: `${CLAUDE}:${p.id}`, label: p.id === LOGIN_PROVIDER ? 'Claude Code' : `Claude Code · ${p.name}`, agent: CLAUDE, provider: p.id })),
    ...agents.filter((a) => a.id !== CLAUDE).map((a) => ({ value: a.id, label: a.name, agent: a.id, provider: null })),
  ]
}

export const cliValue = (view: Pick<SessionView, 'agent' | 'provider'>): string => (view.agent === CLAUDE ? `${CLAUDE}:${view.provider ?? LOGIN_PROVIDER}` : view.agent)

type CliSession = Pick<SessionView, 'key' | 'agent' | 'provider' | 'model'>

export function needsNewSession(view: CliSession & Pick<SessionView, 'entries'>, cli: CliChoice) {
  return cliValue(view) !== cli.value && !freshSession(view)
}

export async function switchCli(view: CliSession, cli: CliChoice, model?: string, api: Pick<WwgApi, 'setAgent' | 'setProvider' | 'setModel' | 'setEffort'> = window.wwg, carry?: string | null) {
  const changed = cliValue(view) !== cli.value
  if (cli.agent !== view.agent) await api.setAgent(view.key, cli.agent)
  if (changed && cli.provider) await api.setProvider(view.key, cli.provider)
  // CLI나 연결을 바꾸면 이미 그쪽의 기본 모델로 시작한다.
  if (model !== undefined && (changed ? !!model : model !== (view.model ?? ''))) await api.setModel(view.key, model)
  if (carry) {
    // ACP는 새 세션의 모델까지 정해야 그 강도를 받는지 알 수 있다.
    try {
      await api.setEffort(view.key, carry)
    } catch (err) {
      if (errorText(err) !== '잘못된 요청') throw err
    }
  }
}

const efforts = new Map(Object.entries({ off: '끄기', none: '끄기', low: '낮음', medium: '보통', high: '높음', xhigh: '매우 높음', max: '최대' }))
export const effortName = (choice: EffortChoice) => efforts.get(choice.value) ?? choice.displayName

export function cliModelLabel(label: string, model: string | null, models: ModelChoice[], view?: Pick<SessionView, 'effort' | 'effortChoices'>) {
  const effort = view?.effort
  const choice = view?.effortChoices.find((c) => c.value === effort)
  const suffix = effort ? ` · ${effortName(choice ?? { value: effort, displayName: effort })}` : ''
  return `${label} · ${findModel(models, model)?.displayName ?? modelLabel(model) ?? '기본 모델'}${suffix}`
}

const defaultModel = { value: '', displayName: '기본 모델', supportsAutoMode: false }

export function scheduleModelRead(cli: string, column: 'cli' | 'model', result: readonly ModelChoice[] | 'error' | null | undefined, read: (cli: string, force: boolean) => void) {
  if (!cli || result !== undefined) return
  if (column === 'model') return read(cli, false)
  // ACP는 목록만 읽어도 빈 세션을 만들 수 있다.
  const timer = setTimeout(() => read(cli, false), 300)
  return () => clearTimeout(timer)
}

export function pickerChoices(clis: CliChoice[], lists: ReadonlyMap<string, ModelChoice[] | 'error' | null>, settings: ModelSettings, view: CliSession, search: string) {
  const query = search.trim().toLowerCase()
  return clis.map((cli) => {
    const result = lists.get(cli.value)
    const list = Array.isArray(result) ? result : []
    const model = cli.value === cliValue(view) ? view.model : null
    const current = findModel(list, model)
    const models = [defaultModel, ...visibleModels(list, hiddenModels(settings, cli.value), current)]
    if (model && !current) models.push({ ...defaultModel, value: model, displayName: model })
    const matches = cli.label.toLowerCase().includes(query) ? models : models.filter((m) =>
      m.displayName.toLowerCase().includes(query) || m.value.toLowerCase().includes(query))
    return { cli, models: matches, current: current?.value ?? model ?? '' }
  }).filter((row) => row.models.length)
}

export function pickerKey(key: string, column: 'cli' | 'model', index: number, count: number, composing = false) {
  if (composing) return null
  if (key === 'Escape') return 'close'
  if (key === 'Tab') return column === 'cli' ? 'model' : 'cli'
  if (key === 'ArrowLeft') return 'cli'
  if (key === 'ArrowRight') return 'model'
  if (!count) return null
  if (key === 'Enter') return 'pick'
  if (key === 'ArrowDown') return (index + 1) % count
  if (key === 'ArrowUp') return (index + count - 1) % count
  return null
}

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
