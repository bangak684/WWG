import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { checkAuth, parseAuthStatus } from './cli-auth'

const execFile = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async original => ({ ...await original<typeof import('node:child_process')>(), execFile }))

test('Codex는 stdout과 stderr에서 알려진 인증 상태와 종료 코드가 일치할 때만 판정한다', () => {
  for (const status of ['Logged in using ChatGPT', 'Logged in using an API key - sk-test-private',
    'API key configured - sk-test-private', 'Logged in using access token']) {
    for (const [out, err] of [[status, ''], ['', 'warning: config\n\x1b[36m' + status + '\x1b[0m\r\n']]) {
      const result = parseAuthStatus('codex', 0, out, err)
      expect(result.auth).toBe('authenticated')
      expect(JSON.stringify(result)).not.toMatch(/sk-test-private|config|ChatGPT/)
    }
  }
  expect(parseAuthStatus('codex', 1, '', 'Not logged in').auth).toBe('login')
})

test('Codex의 종료 실패, 도움말, 빈 출력과 상충하는 메시지는 로그인 여부를 확정하지 않는다', () => {
  for (const [code, text] of [
    [0, ''], [1, 'Error checking login status: keychain locked'], [0, 'Not logged in'], [1, 'Logged in using ChatGPT'],
    [0, 'Not logged in\nLogged in using ChatGPT'], [1, 'Usage: codex login status'], [2, 'Not logged in'],
    [0, 'Previously logged in using ChatGPT'], [0, 'Unknown status'], [0, 'Error checking login status: failed\nLogged in using ChatGPT'],
    [0, 'Usage: codex login status\nLogged in using ChatGPT'], [1, 'error: configuration failed\nNot logged in'],
    [0, 'Logged in using ChatGPT\n  Not logged in  '], [0, 'Logged in using ChatGPT\nHTTP 503'],
  ] as const) {
    const result = parseAuthStatus('codex', code, '', text)
    expect(result.auth).toBe('unknown')
    expect(JSON.stringify(result)).not.toContain('keychain')
  }
})

test('Claude는 로그인 상태 JSON의 불리언만 읽고 사용자 식별 정보와 키는 노출하지 않는다', () => {
  for (const loggedIn of [true, false]) {
    const output = JSON.stringify({ loggedIn, authMethod: loggedIn ? 'api_key' : 'none', email: 'person@example.test', apiKey: 'secret-test' })
    const result = parseAuthStatus('claude', loggedIn ? 0 : 1, output, 'diagnostic secret-test')
    expect(result.auth).toBe(loggedIn ? 'authenticated' : 'login')
    expect(JSON.stringify(result)).not.toMatch(/person|example|secret-test|api_key/)
  }
})

test('Claude는 미지원, 잘못된 형식, 상태와 종료 코드가 어긋난 응답을 미확인으로 둔다', () => {
  for (const [code, out] of [
    [0, ''], [1, 'Unknown command auth'], [0, 'Logged in'], [0, 'null'], [0, '{}'], [0, '{"loggedIn":"false"}'],
    [1, '{"loggedIn":true}'], [0, '{"loggedIn":false}'], [2, '{"loggedIn":false}'], [0, '{"loggedIn":true,"authMethod":"none"}'],
    [0, '{"loggedIn":true,"loginExpiresAt":"2020-01-01T00:00:00Z"}'],
    [0, '{"loggedIn":true,"authMethod":false}'], [0, '{"loggedIn":true,"authMethod":" NONE "}'],
    [0, '{"loggedIn":true,"error":"failed"}'], [0, '{"loggedIn":true,"loginExpiresAt":["2099-01-01"]}'],
  ] as const) expect(parseAuthStatus('claude', code, out, '').auth).toBe('unknown')
})

test('Claude의 만료 시각은 실제 날짜와 시간대가 있는 시각만 인증 근거로 사용한다', () => {
  const parse = (loginExpiresAt:unknown) => parseAuthStatus('claude',0,JSON.stringify({ loggedIn:true, loginExpiresAt }), '')
  for (const value of ['9999','2099-02-29T00:00:00Z','2099-12-31T00:00:00','2099-01-01T24:00:00Z',
    '2099-06-31T12:45:00+00:00','2099-01-01T00:00:00+25:00', '2099-01', 9e15, {}, true]) {
    expect(parse(value).auth, String(value)).toBe('unknown')
  }
  for (const value of ['2096-02-29T23:59:59.123456Z','2099-01-01T12:34:00+09:00','2099-02-28T01:02:03-03:30']) {
    expect(parse(value)).toMatchObject({ auth:'authenticated', validUntil:Date.parse(value) })
  }
})

test('인증 서비스의 일시 장애와 상충하는 상태는 재로그인이나 인증 성공으로 확정하지 않는다', () => {
  for (const problem of ['ETIMEDOUT', 'ECONNRESET', 'authentication service temporarily unavailable', 'HTTP 503 Service Unavailable']) {
    const privateDetail = problem + ' account@example.test secret-test'
    for (const status of [true, false]) {
      const code = status ? 0 : 1
      const signed = status ? 'Logged in using ChatGPT' : 'Not logged in'
      const codex = parseAuthStatus('codex',code,signed,privateDetail)
      const claude = parseAuthStatus('claude',code,JSON.stringify({ loggedIn:status }),privateDetail)
      expect([codex.auth,claude.auth],problem).toEqual(['unknown','unknown'])
      expect(JSON.stringify([codex,claude])).not.toMatch(/account@|secret-test/)
    }
  }
  expect(parseAuthStatus('claude',0,'{"loggedIn":true}','Not logged in').auth).toBe('unknown')
  expect(parseAuthStatus('claude',1,'{"loggedIn":false,"authMethod":"oauth"}','').auth).toBe('unknown')
})

test('정상 상태와 명시적인 인증 거절이 서로 다른 줄이나 출력 채널에 섞이면 미확인으로 둔다', () => {
  for (const problem of ['Authentication required', 'Access token expired', 'Invalid credentials', '로그인이 필요합니다.']) {
    const warning = 'warning: checking profile\n' + problem
    expect(parseAuthStatus('claude',0,'{"loggedIn":true}',warning).auth, problem).toBe('unknown')
    expect(parseAuthStatus('codex',0,'Logged in using ChatGPT',warning).auth, problem).toBe('unknown')
    expect(parseAuthStatus('codex',0,warning,'Logged in using ChatGPT').auth, problem).toBe('unknown')
  }
  expect(parseAuthStatus('codex',0,'Logged in using ChatGPT','Login required: false').auth).toBe('authenticated')
  expect(parseAuthStatus('claude',0,'{"loggedIn":true}', 'Please log in if needed').auth).toBe('authenticated')
})

test('인증 시간 초과, 출력 한도 초과, 다른 프로필의 응답은 성공으로 간주하지 않고 임시 폴더를 지운다', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wwg-status-test-'))
  try {
    const file = join(root, 'claude')
    writeFileSync(file, '', { mode: 0o755 })
    const env = { HOME: root, CLAUDE_CONFIG_DIR: join(root, 'main') }
    for (const [error, expected] of [
      [{ killed: true }, '시간'],
      [{ killed: true, code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }, '응답'],
      [null, '프로필'],
    ] as const) {
      let cwd = ''
      execFile.mockImplementationOnce((_file, _args, options, done) => {
        cwd = options.cwd
        done(error, JSON.stringify({ loggedIn: true, configDirectory: join(root, 'other') }), 'account@example.test')
        return {}
      })
      const result = await checkAuth({ kind: 'claude', file, env, dataDir: root })
      expect(result.auth).toBe('unknown')
      expect(result.authMessage).toContain(expected)
      expect(JSON.stringify(result)).not.toMatch(/account@example|other/)
      expect(cwd).toBeTruthy()
      expect(existsSync(cwd)).toBe(false)
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('이미 취소한 인증 명령은 실행하지 않고 진행 중 취소한 성공 응답은 버린다', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wwg-status-test-'))
  try {
    const file = join(root, 'claude')
    writeFileSync(file, '', { mode: 0o755 })
    const target = { kind:'claude' as const, file, env:{ HOME:root }, dataDir:root }
    const controller = new AbortController()
    execFile.mockClear()
    execFile.mockImplementationOnce((_file, _args, options, done) => {
      controller.abort()
      done(null, '{"loggedIn":true}', '')
      return {}
    })
    expect((await checkAuth(target, undefined, controller.signal)).auth).toBe('unknown')
    expect(execFile.mock.calls[0][2].signal).toBe(controller.signal)
    expect((await checkAuth(target, undefined, controller.signal)).auth).toBe('unknown')
    expect(execFile).toHaveBeenCalledOnce()
  } finally { rmSync(root, { recursive:true, force:true }) }
})
