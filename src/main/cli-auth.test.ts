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
  ] as const) expect(parseAuthStatus('claude', code, out, '').auth).toBe('unknown')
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
