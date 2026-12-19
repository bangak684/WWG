// Claude 세션이 모델을 부르는 곳. ACP 에이전트는 자기 설정을 따르므로 상관없다
export type ProviderKind = 'login' | 'anthropic' | 'bedrock' | 'vertex' | 'custom'

// 비밀(키, 토큰)은 여기에 없다. 하네스 설정에 보관하고 화면에는 유무만 알린다
export type ProviderConfig = {
  id: string
  name: string
  kind: ProviderKind
  baseUrl?: string // custom: Anthropic Messages API를 받는 주소
  region?: string // bedrock, vertex
  profile?: string // bedrock: ~/.aws의 프로필
  projectId?: string // vertex
  model?: string // 비우면 Claude Code의 기본 모델
  smallModel?: string // 비우면 Claude Code가 정한다
}
export type ProviderView = ProviderConfig & { hasSecret: boolean; legacySecret?: boolean; keyError?: boolean }
export type ProviderState = { providers: ProviderView[]; folders: Record<string, string> }

// 화면이 보내는 저장 요청. id가 없으면 새로 만든다.
// secret: 없으면 그대로 두고, null이면 지우고, 글이면 바꾼다
export type ProviderInput = Omit<ProviderConfig, 'id'> & { id?: string; secret?: string | null }

export const LOGIN_PROVIDER = 'login' // 이 Mac의 Claude Code 로그인. 지울 수 없다
export const LOGIN_CONFIG: ProviderConfig = { id: LOGIN_PROVIDER, name: 'Claude Code 로그인', kind: 'login' }

export type Field = 'baseUrl' | 'region' | 'profile' | 'projectId' | 'model' | 'smallModel' | 'secret'
type KindSpec = { label: string; required: Field[]; optional: Field[]; secretLabel?: string }

export const KINDS: Record<Exclude<ProviderKind, 'login'>, KindSpec> = {
  anthropic: { label: 'Anthropic API 키', required: ['secret'], optional: ['model', 'smallModel'], secretLabel: 'API 키' },
  bedrock: { label: 'Amazon Bedrock', required: ['region'], optional: ['profile', 'secret', 'model', 'smallModel'], secretLabel: 'Bedrock API 키 (비우면 AWS 프로필)' },
  vertex: { label: 'Google Vertex AI', required: ['region', 'projectId'], optional: ['model', 'smallModel'] },
  custom: { label: '호환 주소 (OpenRouter, LiteLLM, 로컬 등)', required: ['baseUrl'], optional: ['secret', 'model', 'smallModel'], secretLabel: '토큰' },
}

export const FIELD_LABEL: Record<Field, string> = {
  baseUrl: '주소',
  region: '지역',
  profile: 'AWS 프로필',
  projectId: '프로젝트 ID',
  model: '모델',
  smallModel: '작은 모델',
  secret: '키',
}

export function kindLabel(kind: ProviderKind): string {
  return kind === 'login' ? 'Claude Code 로그인' : KINDS[kind].label
}
