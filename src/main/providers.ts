import { randomUUID } from 'node:crypto'
import { readFileSync, unlinkSync } from 'node:fs'
import { claudeProfiles, writePrivateJson } from './harness-keys'
import { redactCredentials } from './redact'
import { FIELD_LABEL, KINDS, LOGIN_CONFIG, LOGIN_PROVIDER, type Field, type ProviderConfig, type ProviderInput, type ProviderKind, type ProviderState } from '../shared/providers'

// 비밀을 OS 키체인으로 잠그는 것. 앱에서는 Electron의 safeStorage다
export type Vault = { available(retry?: boolean): Promise<boolean>; encrypt(text: string): Promise<Buffer>; decrypt(data: Buffer): Promise<string> }

// 프로바이더가 정하는 환경 변수. 로그인 셸에 남아 있는 값이 고른 프로바이더와 섞이지 않게 먼저 지운다
export const MANAGED_ENV = [
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL',
  'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_SKIP_BEDROCK_AUTH', 'CLAUDE_CODE_SKIP_VERTEX_AUTH',
  'ANTHROPIC_BEDROCK_BASE_URL', 'ANTHROPIC_VERTEX_BASE_URL', 'AWS_BEARER_TOKEN_BEDROCK', 'ANTHROPIC_VERTEX_PROJECT_ID', 'CLOUD_ML_REGION',
]
// 키 없이 쓰는 로컬 주소에도 무엇인가 넣는다. 비워 두면 Claude Code가 이 Mac의 로그인을 그 주소로 보낼 수 있다
export const NO_KEY = 'wwg-no-key'
const SESSION_LIMIT = 1000

function fail(message: string): never {
  throw new Error(message)
}

const PATTERNS: Partial<Record<Field, RegExp>> = {
  region: /^[a-z0-9-]{2,32}$/,
  profile: /^[A-Za-z0-9_.+-]{1,64}$/,
  projectId: /^[a-z][a-z0-9-]{4,61}[a-z0-9]$/,
  model: /^[A-Za-z0-9._:/@[\]-]{1,200}$/,
  smallModel: /^[A-Za-z0-9._:/@[\]-]{1,200}$/,
}

// https만 받는다. 이 Mac 안의 주소(LiteLLM, Ollama 같은 로컬 게이트웨이)는 http도 받는다
export function isAllowedBaseUrl(text: string): boolean {
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return false
  }
  if (url.username || url.password || text.length > 2048) return false
  if (url.protocol === 'https:') return true
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
}

const isKind = (v: unknown): v is Exclude<ProviderKind, 'login'> => typeof v === 'string' && Object.hasOwn(KINDS, v)

// 화면이나 파일에서 온 값을 믿지 않는다. 그 종류가 쓰지 않는 칸은 버린다
export function validateConfig(v: unknown, id: string): ProviderConfig {
  if (typeof v !== 'object' || v === null) fail('잘못된 요청')
  const o = v as Record<string, unknown>
  const name = typeof o.name === 'string' ? o.name.trim() : ''
  if (!name || name.length > 60) fail('이름을 1~60자로 적어 주세요')
  if (!isKind(o.kind)) fail('모르는 종류입니다')
  const spec = KINDS[o.kind]
  const config: ProviderConfig = { id, name, kind: o.kind }
  for (const field of [...spec.required, ...spec.optional]) {
    if (field === 'secret') continue
    const raw = o[field]
    const value = typeof raw === 'string' ? raw.trim() : ''
    if (!value) {
      if (spec.required.includes(field)) fail(`${FIELD_LABEL[field]}을(를) 적어 주세요`)
      continue
    }
    const ok = field === 'baseUrl' ? isAllowedBaseUrl(value) : PATTERNS[field]!.test(value)
    if (!ok) fail(field === 'baseUrl' ? '주소는 https://로 시작해야 합니다 (이 Mac 안의 주소만 http 가능)' : `${FIELD_LABEL[field]}의 모양이 맞지 않습니다`)
    config[field] = value
  }
  return config
}

function validateSecret(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return v
  if (typeof v !== 'string') fail('잘못된 요청')
  const secret = v.trim()
  // 제어 문자가 섞이면 환경 변수로 넘길 때 다른 값이 될 수 있다
  if (!secret || secret.length > 8192 || /[\u0000-\u001f\u007f]/.test(secret)) fail('키의 모양이 맞지 않습니다')
  return secret
}

// 프로바이더 하나로 Claude Code 프로세스의 환경을 만든다. 로그인은 지금까지처럼 셸 환경 그대로다
export function providerEnv(base: Record<string, string>, config: ProviderConfig, secret: string | undefined): Record<string, string> {
  if (config.kind === 'login') return base
  const env = { ...base }
  for (const key of MANAGED_ENV) delete env[key]
  switch (config.kind) {
    case 'anthropic':
      env.ANTHROPIC_API_KEY = secret ?? fail(`${config.name}: 키가 없습니다`)
      break
    case 'bedrock':
      env.CLAUDE_CODE_USE_BEDROCK = '1'
      env.AWS_REGION = config.region!
      if (config.profile) env.AWS_PROFILE = config.profile
      if (secret) env.AWS_BEARER_TOKEN_BEDROCK = secret
      break
    case 'vertex':
      env.CLAUDE_CODE_USE_VERTEX = '1'
      env.CLOUD_ML_REGION = config.region!
      env.ANTHROPIC_VERTEX_PROJECT_ID = config.projectId!
      break
    case 'custom':
      env.ANTHROPIC_BASE_URL = config.baseUrl!
      env.ANTHROPIC_AUTH_TOKEN = secret ?? NO_KEY
      break
  }
  if (config.model) env.ANTHROPIC_MODEL = config.model
  if (config.smallModel) {
    env.ANTHROPIC_DEFAULT_HAIKU_MODEL = config.smallModel
    env.ANTHROPIC_SMALL_FAST_MODEL = config.smallModel // 예전 이름
  }
  return env
}

function readJson(file: string): Record<string, unknown> {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as unknown
    return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

const stringMap = (v: unknown): Record<string, string> =>
  typeof v === 'object' && v !== null ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string')) : {}

export type ProviderStore = Awaited<ReturnType<typeof createProviderStore>>

// file: {"providers": [...], "folders": {폴더: id}, "sessions": {세션 id: id}} — 비밀은 없다
// secretsFile: {"secrets": {id: OS 키체인으로 암호화한 base64}}
export async function createProviderStore(opts: { file: string; secretsFile: string; claudeHome: string; vault: Vault; newId?: () => string }) {
  const { file, secretsFile, vault } = opts
  const newId = opts.newId ?? (() => `p-${randomUUID()}`)
  const data = readJson(file)
  const providers: ProviderConfig[] = []
  for (const raw of Array.isArray(data.providers) ? data.providers : []) {
    const id = (raw as { id?: unknown })?.id
    if (typeof id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(id) || id === LOGIN_PROVIDER || providers.some((p) => p.id === id)) continue
    try {
      providers.push(validateConfig(raw, id))
    } catch {
      // 손으로 고치다 틀린 항목은 건너뛴다
    }
  }
  const known = (id: string) => id === LOGIN_PROVIDER || providers.some((p) => p.id === id)
  const folders = Object.fromEntries(Object.entries(stringMap(data.folders)).filter(([, id]) => known(id)))
  const sessions = Object.fromEntries(Object.entries(stringMap(data.sessions)).filter(([, id]) => known(id)))

  // 이전 앱의 암호문은 사용자가 이관을 요청할 때만 연다.
  const profiles = claudeProfiles(opts.claudeHome)
  const sealed = new Map(Object.entries(stringMap(readJson(secretsFile).secrets)))
  const config = (id: string): ProviderConfig => (id === LOGIN_PROVIDER ? LOGIN_CONFIG : (providers.find((p) => p.id === id) ?? fail('모르는 사용 CLI입니다')))
  const saveConfig = () => writePrivateJson(file, { providers, folders, sessions })
  const folderOf = (dir: string) => folders[dir] ?? LOGIN_PROVIDER
  function forgetLegacy(id: string) {
    if (!sealed.has(id)) return
    const rest = new Map(sealed)
    rest.delete(id)
    if (rest.size) writePrivateJson(secretsFile, { secrets: Object.fromEntries(rest) })
    else unlinkSync(secretsFile)
    sealed.delete(id)
  }
  const state = (): ProviderState => ({
    providers: [LOGIN_CONFIG, ...providers].map(p => {
      try {
        return { ...p, hasSecret: p.kind !== 'login' && profiles.has(p.id), ...(sealed.has(p.id) && { legacySecret: true }) }
      } catch { return { ...p, hasSecret: false, keyError: true } }
    }),
    folders: { ...folders },
  })

  return {
    state,
    async migrateKey(id: string) {
      const p = config(id)
      const old = sealed.get(id)
      if (!old || p.kind === 'login' || p.kind === 'vertex') fail('이전 키가 없습니다.')
      if (!await vault.available(true)) fail('키체인 접근을 확인하세요.')
      const secret = validateSecret(await vault.decrypt(Buffer.from(old, 'base64')))
      if (!secret || config(id) !== p || sealed.get(id) !== old) fail('연결이 변경되었습니다. 다시 시도하세요.')
      if (profiles.has(id) && profiles.read(p) !== secret) fail('Claude Code에 다른 키가 있어 이전 키를 보존했습니다.')
      profiles.write(p, providerEnv({}, p, secret))
      if (profiles.read(p) !== secret) fail('이전 키를 보존했습니다. 저장한 키를 확인하세요.')
      forgetLegacy(id)
      return state()
    },

    async save(input: unknown): Promise<ProviderState> {
      const o = (typeof input === 'object' && input !== null ? input : fail('잘못된 요청')) as Record<string, unknown>
      const editing = o.id === undefined ? null : typeof o.id === 'string' && o.id !== LOGIN_PROVIDER && providers.some((p) => p.id === o.id) ? o.id : fail('모르는 사용 CLI입니다')
      const id = editing ?? newId()
      const next = validateConfig(o, id)
      const secret = validateSecret((o as ProviderInput).secret)
      const spec = KINDS[next.kind as Exclude<ProviderKind, 'login'>]
      const takesSecret = spec.required.includes('secret') || spec.optional.includes('secret')
      if (typeof secret === 'string' && !takesSecret) fail('이 종류는 키를 쓰지 않습니다')
      if (editing && config(id).kind !== next.kind) fail('연결 종류를 바꿀 수 없습니다.')
      const previous = editing ? config(id) : undefined
      if (!editing && (known(id) || profiles.has(id) || sealed.has(id))) fail('연결 ID가 겹칩니다. 다시 시도하세요.')
      const retained = secret === undefined && takesSecret && previous && (profiles.has(id) || sealed.has(id))
      if (retained && previous.baseUrl !== next.baseUrl) fail('주소를 바꾸려면 키를 다시 입력하거나 저장된 키를 지워 주세요.')
      if (spec.required.includes('secret') && !retained && typeof secret !== 'string') fail('키를 넣어 주세요')
      if (typeof secret === 'string') {
        profiles.write(next, providerEnv({}, next, secret))
        forgetLegacy(id)
      } else if (retained && previous && profiles.has(id)) {
        const existing = profiles.read(previous)
        if (existing) profiles.write(next, providerEnv({}, next, existing))
      } else if (secret === null) {
        profiles.remove(id)
        forgetLegacy(id)
      }
      const at = providers.findIndex((p) => p.id === id)
      if (at >= 0) providers[at] = next
      else providers.push(next)
      saveConfig()
      return state()
    },

    remove(id: string): ProviderState {
      if (id === LOGIN_PROVIDER || !providers.some((p) => p.id === id)) fail('지울 수 없는 사용 CLI입니다')
      profiles.remove(id)
      forgetLegacy(id)
      providers.splice(providers.findIndex((p) => p.id === id), 1)
      for (const map of [folders, sessions]) for (const [k, v] of Object.entries(map)) if (v === id) delete map[k]
      saveConfig()
      return state()
    },

    setFolder(dir: string, id: string): ProviderState {
      config(id)
      if (id === LOGIN_PROVIDER) delete folders[dir]
      else folders[dir] = id
      saveConfig()
      return state()
    },

    // 지난 세션은 그 세션을 시작한 프로바이더로, 모르면 폴더의 기본값으로 잇는다
    forSession(sessionId: string | null, dir: string): string {
      const remembered = sessionId ? sessions[sessionId] : undefined
      return remembered && known(remembered) ? remembered : folderOf(dir)
    },

    remember(sessionId: string, id: string): void {
      if (!known(id) || sessions[sessionId] === id) return
      delete sessions[sessionId]
      sessions[sessionId] = id
      const keys = Object.keys(sessions)
      for (const k of keys.slice(0, Math.max(0, keys.length - SESSION_LIMIT))) delete sessions[k]
      saveConfig()
    },

    has: known,
    kind: (id: string): ProviderKind => config(id).kind,
    name: (id: string): string => config(id).name,
    env(id: string, base: Record<string, string>): Record<string, string> {
      const p = config(id)
      const secret = profiles.read(p)
      if (!secret && sealed.has(id)) fail('하네스 관리 → 계정 및 API 키에서 이전 키를 Claude Code로 옮기거나 새 키를 입력하세요.')
      return providerEnv(base, p, secret)
    },
    redact(text: string, id?: string | null): string {
      if (id && known(id)) {
        try {
          const secret = profiles.read(config(id))
          if (secret) text = text.split(secret).join('••••')
        } catch { /* 읽지 못한 키는 아래의 일반 형식으로 가린다. */ }
      }
      return redactCredentials(text)
    },
  }
}
