import { expect, test, vi } from 'vitest'
import { checkConnection } from './cli-connection'

const small = { value: 'small', displayName: 'Small' }

test('연결 확인은 새로 읽은 모델 수와 모델 선택 미지원, 시간 초과와 오류를 구분한다', async () => {
  const cli = { id: 'muse', command: 'muse' }
  const read = vi.fn().mockResolvedValueOnce([small, { value: 'large', displayName: 'Large' }]).mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error('시간 초과'))
    .mockRejectedValueOnce(new Error('응답 오류'))
  expect((await checkConnection(cli, read)).message).toContain('모델 2개')
  expect(read).toHaveBeenCalledWith('muse', true)
  expect((await checkConnection(cli, read)).message).toContain('모델 선택 목록을 제공하지 않습니다')
  expect((await checkConnection(cli, read)).message).toBe('시간 초과')
  expect((await checkConnection(cli, read)).message).toContain('응답 오류')
})

test('로그인이 필요할 때만 안내 명령이나 CLI 명령 하나를 보여 준다', async () => {
  const read = vi.fn().mockRejectedValue(new Error('로그인이 필요합니다 (Authentication required)'))
  expect((await checkConnection({ id: 'codex', command: 'npx', login: 'codex login' }, read)).login).toBe('codex login')
  expect((await checkConnection({ id: 'omp', command: 'omp' }, read)).login).toBe('omp')
  expect((await checkConnection({ id: 'custom', command: '/a b/cli' }, read)).login).toBe("'/a b/cli'")
})

const cli = { id: 'claude', command: 'claude', login: 'claude' }

test('모델 목록만으로 인증을 추정하지 않으며 정상적인 빈 목록과 잘못된 응답을 구별한다', async () => {
  for (const models of [[], [small]]) {
    const result = await checkConnection(cli, vi.fn().mockResolvedValue(models))
    expect(result).toMatchObject({ state: 'connected', auth: 'unknown', modelCount: models.length })
  }
  for (const response of [null, undefined, {}, 'unknown', { length: 2 }, [null], [{}], [{ error: 'unauthorized' }],
    [{ ...small, value:'small\rtest' }], [{ ...small, displayName:'\u200b' }], [{ ...small, resolvedModel:12 }],
    [{ ...small, effortChoices:[{ value:'x',displayName:'\n' }] }], [{ ...small, supportsFastMode:'yes' }],
    [small, { ...small, displayName:'Conflicting label' }], [{ ...small, effortChoices:[small,small] }],
    [{ ...small, value:'\u200e' }], [{ ...small, displayName:'\u00ad\u2060' }],
    [{ value: 27, displayName: null }], [{ value: 'small' }], [{ ...small, value: ' ' }], [small, { ...small, displayName: '' }], Array(1)]) {
    const result = await checkConnection(cli, vi.fn().mockResolvedValue(response))
    expect(result).toMatchObject({ state: 'failed', auth: 'unknown' })
    expect(result.modelCount).toBeUndefined()
  }
})

test('저장된 인증과 실제 연결이 다를 때 연결이 요청한 재인증을 우선하고 모델 수는 따로 보존한다', async () => {
  const read = vi.fn().mockResolvedValueOnce([small]).mockRejectedValueOnce(new Error('Authentication required'))
  const loggedOut = await checkConnection(cli, read, { auth: 'login' })
  expect(loggedOut).toMatchObject({ state: 'login', auth: 'login', login: 'claude', modelCount: 1 })
  const rejected = await checkConnection(cli, read, { auth: 'authenticated' })
  expect(rejected).toMatchObject({ state: 'login', auth: 'login', login: 'claude' })
  expect(rejected.authMessage).toContain('다시')
  expect(rejected.modelCount).toBeUndefined()
})

test('인증 상태가 확인돼도 연결 장애를 덮지 않는다', async () => {
  for (const auth of ['authenticated', 'login', 'unknown'] as const) {
    const result = await checkConnection(cli, vi.fn().mockRejectedValue(new Error('ETIMEDOUT')), { auth })
    expect(result).toMatchObject({ state: 'failed', auth })
    expect(result.message).toContain('시간 초과')
    expect(result.modelCount).toBeUndefined()
  }
})

test('ACP 및 명시적인 인증 거절만 로그인으로 분류한다', async () => {
  for (const rejection of [{ code: -32000 }, { status: 401 }, { code: 'AUTH_REQUIRED' }, new Error('HTTP 401 Unauthorized'),
    new Error('API Error: 401 {"type":"authentication_error"}'), new Error('Authentication required: Please log in'),
    new Error('Not logged in · Please run /login'), new Error('Invalid API key'), new Error('Access token expired')]) {
    expect(await checkConnection(cli, vi.fn().mockRejectedValue(rejection))).toMatchObject({ state: 'login', auth: 'login' })
  }
  for (const problem of ['authentication service timed out', 'HTTP 429 Too Many Requests', '403 Forbidden', 'HTTP 503 service unavailable',
    'ECONNRESET while refreshing credentials', 'unknown command: auth', 'authentication status unknown', 'login required: false',
    'unexpected response after 401 ms', '401 models found but response invalid', 'Authentication required = false']) {
    const result = await checkConnection(cli, vi.fn().mockRejectedValue(new Error(problem)))
    expect(result).toMatchObject({ state: 'failed', auth: 'unknown' })
    expect(result.login).toBeUndefined()
  }
})

test('ACP 종료 메시지에 포함된 명시적인 로그인 오류를 알아보고 일시 장애와 구분한다', async () => {
  const exited = (stderr: string) => checkConnection(cli, vi.fn().mockRejectedValue(
    new Error('Test CLI 프로세스가 끝났습니다 (code 1)\n' + stderr)))
  for (const line of ['Not logged in', 'Access token expired', 'warning: config\r\n\x1b[31mError: Not logged in\x1b[0m',
    '로그인이 필요합니다 (secret-test)', 'Not logged in · secret-test']) {
    const result = await exited(line)
    expect(result).toMatchObject({ state: 'login', auth: 'login' })
    expect(JSON.stringify(result)).not.toMatch(/secret-test|Test CLI/)
  }
  for (const line of ['Authentication required: false', 'Not logged in\nHTTP 429', 'Access token expired\nETIMEDOUT',
    'example: Not logged in', 'authentication service timed out']) {
    expect(await exited(line)).toMatchObject({ state: 'failed', auth: 'unknown' })
  }
})

test('오류의 시간·개수·종료 코드는 HTTP 상태가 아니며 일시 장애와 명시된 인증 실패를 구별한다', async () => {
  const check = (detail: unknown) => checkConnection(cli, vi.fn().mockRejectedValue(detail))
  for (const reason of ['HTTP 401 Unauthorized (429 ms)', 'Not logged in after 504 ms', 'Invalid API key (request 503)',
    'Not logged in: no credentials found', 'Authentication required: no valid login token',
    'HTTP/1.1 200 Connection established\r\nHTTP/2 401', 'Authentication required (403 tokens)', 'Access token has expired', 'Expired access token', 'Sign in required']) {
    expect(await check(new Error(reason)), reason).toMatchObject({ state:'login', auth:'login' })
  }
  for (const [detail, expected] of [
    [{ status:503, message:'로그인이 필요합니다 (temporary)' }, '서비스'],
    [{ code:'ECONNRESET', message:'로그인이 필요합니다' }, '서비스'],
    [{ status:429, message:'Please log in (timeout)' }, '한도'],
    [new Error('Please log in\nHTTP/1.1 200 Connection established\nHTTP/2 503'), '서비스'],
    [new Error('HTTP 100 Continue\nHTTP 429'), '한도'],
    [new Error('Authentication required? false'), '오류'],
    [new Error('Not logged in: false'), '오류'],
    [new Error('Please log in if needed'), '오류'],
    [new Error('authentication service timed out (401 ms)'), '시간 초과'],
    [new Error('network error after 429 ms'), '서비스'],
    [new Error('unexpected response after 504 ms'), '오류'],
    [new Error('403 items, 429 tokens, 500 ms'), '오류'],
    [new Error('HTTP 503 while refreshing credentials'), '서비스'],
    [new Error('CLI 프로세스가 끝났습니다 (code 401)\nwarning: login required'), '종료'],
  ] as const) {
    const result = await check(detail)
    expect(result, detail.message).toMatchObject({ state:'failed', auth:'unknown', message:expect.stringContaining(expected) })
    expect(result.login).toBeUndefined()
  }
})

test('연결 오류의 인증 헤더, 토큰, URL과 임의 응답은 관리 결과로 전달하지 않는다', async () => {
  for (const detail of ['Authorization: Bearer secret-test', 'refresh_token=secret-test', 'https://user:secret-test@host/',
    '{"password":"secret-test","account":"user@example.com"}', 'unexpected response secret-test', 'Authentication required (secret-test)']) {
    const result = await checkConnection(cli, vi.fn().mockRejectedValue(new Error(detail)))
    expect(JSON.stringify(result)).not.toMatch(/secret-test|user@example/)
  }
})
