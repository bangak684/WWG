import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { LOGIN_CONFIG, LOGIN_PROVIDER } from '../shared/providers'
import { createProviderStore, isAllowedBaseUrl, NO_KEY, providerEnv, validateConfig, type Vault } from './providers'

// 진짜 키체인 대신 글자를 뒤집고 표식을 붙이는 금고. 파일에 원래 글이 남지 않는지 볼 수 있다
const fakeVault = (available = true): Vault => ({
  available: async () => available,
  encrypt: async (text) => Buffer.from(`locked:${[...text].reverse().join('')}`),
  decrypt: async (data) => {
    const s = data.toString()
    if (!s.startsWith('locked:')) throw new Error('bad')
    return [...s.slice(7)].reverse().join('')
  },
})

function files() {
  const dir = mkdtempSync(join(tmpdir(), 'wwg-providers-'))
  return { file: join(dir, 'providers.json'), secretsFile: join(dir, 'provider-secrets.json') }
}

let n = 0
const make = (f = files(), vault = fakeVault()) => createProviderStore({ ...f, vault, newId: () => `p-${++n}` })

const KEY = 'fake-provider-key-for-tests-only'
const SHELL = { PATH: '/usr/bin', HOME: '/Users/me', ANTHROPIC_API_KEY: 'from-shell', ANTHROPIC_BASE_URL: 'https://old.example', CLAUDE_CODE_USE_BEDROCK: '1' }

test('로그인 프로바이더는 셸 환경을 그대로 쓴다', () => {
  expect(providerEnv(SHELL, LOGIN_CONFIG, undefined)).toBe(SHELL)
})

test('종류마다 맞는 환경 변수를 넣고 셸에 남은 값은 지운다', () => {
  expect(providerEnv(SHELL, { id: 'a', name: 'A', kind: 'anthropic', model: 'claude-opus-5-5' }, KEY)).toEqual({ PATH: '/usr/bin', HOME: '/Users/me', ANTHROPIC_API_KEY: KEY, ANTHROPIC_MODEL: 'claude-opus-5-5' })
  expect(providerEnv(SHELL, { id: 'b', name: 'B', kind: 'bedrock', region: 'us-west-2', profile: 'work' }, undefined)).toEqual({ PATH: '/usr/bin', HOME: '/Users/me', CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'us-west-2', AWS_PROFILE: 'work' })
  expect(providerEnv(SHELL, { id: 'b', name: 'B', kind: 'bedrock', region: 'us-west-2' }, 'bedrock-token')).toMatchObject({ AWS_BEARER_TOKEN_BEDROCK: 'bedrock-token' })
  expect(providerEnv(SHELL, { id: 'v', name: 'V', kind: 'vertex', region: 'global', projectId: 'my-project' }, undefined)).toEqual({ PATH: '/usr/bin', HOME: '/Users/me', CLAUDE_CODE_USE_VERTEX: '1', CLOUD_ML_REGION: 'global', ANTHROPIC_VERTEX_PROJECT_ID: 'my-project' })
  expect(providerEnv(SHELL, { id: 'c', name: 'C', kind: 'custom', baseUrl: 'https://openrouter.ai/api', smallModel: 'anthropic/claude-haiku-5-5' }, 'or-token')).toEqual({
    PATH: '/usr/bin', HOME: '/Users/me', ANTHROPIC_BASE_URL: 'https://openrouter.ai/api', ANTHROPIC_AUTH_TOKEN: 'or-token', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'anthropic/claude-haiku-5-5', ANTHROPIC_SMALL_FAST_MODEL: 'anthropic/claude-haiku-5-5',
  })
})

test('키 없는 호환 주소에도 로그인 대신 쓸 값을 넣는다', () => {
  expect(providerEnv({}, { id: 'c', name: 'C', kind: 'custom', baseUrl: 'http://localhost:4000' }, undefined).ANTHROPIC_AUTH_TOKEN).toBe(NO_KEY)
})

test('키가 필요한데 없으면 띄우지 않는다', () => {
  expect(() => providerEnv({}, { id: 'a', name: '회사 키', kind: 'anthropic' }, undefined)).toThrow('회사 키: 키가 없습니다')
})

test('주소는 https만, http는 이 Mac 안만 받는다', () => {
  expect(isAllowedBaseUrl('https://openrouter.ai/api')).toBe(true)
  expect(isAllowedBaseUrl('http://localhost:4000')).toBe(true)
  expect(isAllowedBaseUrl('http://127.0.0.1:11434')).toBe(true)
  expect(isAllowedBaseUrl('http://example.com')).toBe(false)
  expect(isAllowedBaseUrl('https://user:pw@example.com')).toBe(false)
  expect(isAllowedBaseUrl('file:///etc/passwd')).toBe(false)
  expect(isAllowedBaseUrl('그냥 글')).toBe(false)
})

test('검사는 빠진 칸과 틀린 모양을 거부하고 그 종류가 쓰지 않는 칸은 버린다', () => {
  expect(() => validateConfig({ name: 'V', kind: 'vertex', region: 'us-east5' }, 'p')).toThrow('프로젝트 ID')
  expect(() => validateConfig({ name: 'B', kind: 'bedrock', region: 'US EAST' }, 'p')).toThrow('지역')
  expect(() => validateConfig({ name: '', kind: 'anthropic' }, 'p')).toThrow('이름')
  expect(() => validateConfig({ name: 'X', kind: 'login' }, 'p')).toThrow('모르는 종류')
  expect(validateConfig({ name: ' A ', kind: 'anthropic', baseUrl: 'https://x.example', region: 'us-east-1', model: 'claude-sonnet-5-5' }, 'p')).toEqual({ id: 'p', name: 'A', kind: 'anthropic', model: 'claude-sonnet-5-5' })
})

test('키는 암호화해서만 파일에 쓰고 화면 상태에는 있는지만 담는다', async () => {
  const f = files()
  const store = await make(f)
  const state = await store.save({ name: '회사 키', kind: 'anthropic', secret: KEY })
  const saved = state.providers.find((p) => p.name === '회사 키')!
  expect(saved).toEqual({ id: saved.id, name: '회사 키', kind: 'anthropic', hasSecret: true })
  expect(JSON.stringify(state)).not.toContain(KEY)
  expect(readFileSync(f.file, 'utf8')).not.toContain(KEY)
  expect(readFileSync(f.secretsFile, 'utf8')).not.toContain(KEY)
  expect(statSync(f.secretsFile).mode & 0o777).toBe(0o600)
  expect(store.env(saved.id, {}).ANTHROPIC_API_KEY).toBe(KEY)

  // 다시 띄우면 키체인으로 풀어 쓴다
  const again = await make(f)
  expect(again.env(saved.id, {}).ANTHROPIC_API_KEY).toBe(KEY)
  expect(again.state().providers[0]).toEqual({ ...LOGIN_CONFIG, hasSecret: false })
})

test('편집할 때 키를 비우면 그대로 두고 null이면 지운다', async () => {
  const store = await make()
  const { id } = (await store.save({ name: 'OR', kind: 'custom', baseUrl: 'https://openrouter.ai/api', secret: 'or-secret-token' })).providers[1]
  await store.save({ id, name: 'OpenRouter', kind: 'custom', baseUrl: 'https://openrouter.ai/api' })
  expect(store.env(id, {}).ANTHROPIC_AUTH_TOKEN).toBe('or-secret-token')
  await store.save({ id, name: 'OpenRouter', kind: 'custom', baseUrl: 'https://openrouter.ai/api', secret: null })
  expect(store.env(id, {}).ANTHROPIC_AUTH_TOKEN).toBe(NO_KEY)
  await expect(store.save({ id, name: 'A', kind: 'anthropic' })).rejects.toThrow('키를 넣어 주세요')
})

test('키체인을 쓸 수 없으면 키를 저장하지 않는다', async () => {
  const store = await make(files(), fakeVault(false))
  await expect(store.save({ name: 'A', kind: 'anthropic', secret: KEY })).rejects.toThrow('안전하게 보관할 수 없어')
  expect(store.state()).toMatchObject({ secretsAvailable: false, providers: [LOGIN_CONFIG] })
  // 키가 없어도 되는 종류는 저장한다
  await store.save({ name: 'Bedrock', kind: 'bedrock', region: 'us-east-1', profile: 'default' })
  expect(store.state().providers).toHaveLength(2)
})

test('제어 문자가 섞인 키와 모르는 id는 거부한다', async () => {
  const store = await make()
  await expect(store.save({ name: 'A', kind: 'anthropic', secret: 'sk\nANTHROPIC_BASE_URL=x' })).rejects.toThrow('키의 모양')
  await expect(store.save({ id: 'p-nope', name: 'A', kind: 'anthropic', secret: KEY })).rejects.toThrow('모르는 사용 CLI')
  await expect(store.save({ id: LOGIN_PROVIDER, name: 'A', kind: 'anthropic', secret: KEY })).rejects.toThrow('모르는 사용 CLI')
  expect(() => store.remove(LOGIN_PROVIDER)).toThrow('지울 수 없는')
})

test('폴더 기본값과 세션별 기억, 지우면 함께 정리한다', async () => {
  const f = files()
  const store = await make(f)
  const { id } = (await store.save({ name: 'B', kind: 'bedrock', region: 'us-east-1' })).providers[1]
  expect(store.forSession(null, '/a')).toBe(LOGIN_PROVIDER)
  store.setFolder('/a', id)
  expect(store.forSession(null, '/a')).toBe(id)
  store.remember('s1', LOGIN_PROVIDER)
  expect(store.forSession('s1', '/a')).toBe(LOGIN_PROVIDER) // 그 세션을 시작한 프로바이더가 이긴다
  expect(store.forSession('s2', '/a')).toBe(id)
  store.remember('s2', id)
  expect(() => store.setFolder('/a', 'p-nope')).toThrow('모르는 사용 CLI')

  const again = await make(f)
  expect(again.forSession('s2', '/b')).toBe(id)
  again.remove(id)
  expect(again.forSession('s2', '/a')).toBe(LOGIN_PROVIDER)
  expect(again.state().folders).toEqual({})
})

test('오류 글에 섞인 키를 가린다', async () => {
  const store = await make()
  await store.save({ name: 'A', kind: 'anthropic', secret: KEY })
  expect(store.redact(`401 invalid x-api-key ${KEY}`)).toBe('401 invalid x-api-key ••••')
})

test('손으로 틀리게 고친 파일은 그 항목만 건너뛴다', async () => {
  const f = files()
  const { writeFileSync } = await import('node:fs')
  writeFileSync(f.file, JSON.stringify({ providers: [{ id: 'ok', name: 'B', kind: 'bedrock', region: 'us-east-1' }, { id: 'bad', name: 'C', kind: 'custom', baseUrl: 'http://evil.example' }, { id: LOGIN_PROVIDER, name: 'X', kind: 'anthropic' }], folders: { '/a': 'bad' } }))
  writeFileSync(f.secretsFile, JSON.stringify({ secrets: { ok: 'not-locked' } }))
  const store = await make(f)
  expect(store.state()).toEqual({ providers: [{ ...LOGIN_CONFIG, hasSecret: false }, { id: 'ok', name: 'B', kind: 'bedrock', region: 'us-east-1', hasSecret: false }], folders: {}, secretsAvailable: true })
})
