import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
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

function writeJson(file: string, value: unknown, mode?: number): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2), mode === undefined ? undefined : { mode })
  renameSync(`${file}.tmp`, file)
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
export async function createProviderStore(opts: { file: string; secretsFile: string; vault: Vault; paused?: boolean; newId?: () => string }) {
  const { file, secretsFile, vault } = opts
  const newId = opts.newId ?? (() => `p-${randomUUID().slice(0, 8)}`)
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

  const secretsAvailable = !opts.paused && await vault.available().catch(() => false)
  const sealed = new Map<string, string>() // 암호화한 것. 파일에 그대로 쓴다
  const plain = new Map<string, string>() // 세션을 띄울 때 쓴다. 메인 프로세스의 메모리에만 있다
  for (const [id, b64] of Object.entries(stringMap(readJson(secretsFile).secrets))) {
    if (!known(id)) continue
    sealed.set(id, b64)
    if (!secretsAvailable) continue
    try {
      plain.set(id, await vault.decrypt(Buffer.from(b64, 'base64')))
    } catch {
      // 풀 수 없는 키는 없는 것으로 본다. 다시 넣으면 된다
    }
  }

  const config = (id: string): ProviderConfig => (id === LOGIN_PROVIDER ? LOGIN_CONFIG : (providers.find((p) => p.id === id) ?? fail('모르는 사용 CLI입니다')))
  const saveConfig = () => writeJson(file, { providers, folders, sessions })
  const saveSecrets = () => writeJson(secretsFile, { secrets: Object.fromEntries(sealed) }, 0o600)
  const folderOf = (dir: string) => folders[dir] ?? LOGIN_PROVIDER

  const state = (): ProviderState => ({
    providers: [LOGIN_CONFIG, ...providers].map((p) => ({ ...p, hasSecret: plain.has(p.id) })),
    folders: { ...folders },
    secretsAvailable,
  })

  return {
    state,

    async save(input: unknown): Promise<ProviderState> {
      if (opts.paused) fail('Claude 연결 설정은 현재 사용 중지 상태입니다.')
      const o = (typeof input === 'object' && input !== null ? input : fail('잘못된 요청')) as Record<string, unknown>
      const editing = o.id === undefined ? null : typeof o.id === 'string' && o.id !== LOGIN_PROVIDER && providers.some((p) => p.id === o.id) ? o.id : fail('모르는 사용 CLI입니다')
      const id = editing ?? newId()
      const next = validateConfig(o, id)
      const secret = validateSecret((o as ProviderInput).secret)
      const spec = KINDS[next.kind as Exclude<ProviderKind, 'login'>]
      const takesSecret = spec.required.includes('secret') || spec.optional.includes('secret')
      if (typeof secret === 'string' && !takesSecret) fail('이 종류는 키를 쓰지 않습니다')
      if (typeof secret === 'string' && !secretsAvailable) fail('이 Mac에서 키를 안전하게 보관할 수 없어 저장하지 않았습니다')
      const willHave = typeof secret === 'string' || (secret === undefined && takesSecret && plain.has(id))
      if (spec.required.includes('secret') && !willHave) fail('키를 넣어 주세요')

      if (typeof secret === 'string') {
        sealed.set(id, (await vault.encrypt(secret)).toString('base64'))
        plain.set(id, secret)
      } else if (!willHave) {
        sealed.delete(id)
        plain.delete(id)
      }
      const at = providers.findIndex((p) => p.id === id)
      if (at >= 0) providers[at] = next
      else providers.push(next)
      saveSecrets()
      saveConfig()
      return state()
    },

    remove(id: string): ProviderState {
      if (opts.paused) fail('Claude 연결 설정은 현재 사용 중지 상태입니다.')
      if (id === LOGIN_PROVIDER || !providers.some((p) => p.id === id)) fail('지울 수 없는 사용 CLI입니다')
      providers.splice(providers.findIndex((p) => p.id === id), 1)
      for (const map of [folders, sessions]) for (const [k, v] of Object.entries(map)) if (v === id) delete map[k]
      sealed.delete(id)
      plain.delete(id)
      saveSecrets()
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
    env: (id: string, base: Record<string, string>): Record<string, string> => providerEnv(base, config(id), plain.get(id)),

    // 오류 글에 키가 섞여 나와도 화면에 보이지 않게 가린다
    redact(text: string): string {
      let out = text
      for (const secret of plain.values()) if (secret.length >= 8) out = out.split(secret).join('••••')
      return out
    },
  }
}
