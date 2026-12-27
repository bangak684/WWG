import { expect, test, vi, afterEach } from 'vitest'
import { fileURLToPath } from 'node:url'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { codexImages, imageBytes, imageEnv } from './codex-images'

const executable = fileURLToPath(new URL('./fixtures/fake-image.mjs', import.meta.url))
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const roots: string[] = []
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }) })
function setup(mode = 'ok') {
  const home = mkdtempSync(join(tmpdir(), 'wwg-image-test-'))
  roots.push(home)
  const env = { CODEX_HOME: home, USER: 'wwg-test-' + mode, PATH: dirname(process.execPath) + ':' + process.env.PATH,
    OPENAI_API_KEY: 'test-secret', CODEX_API_KEY: 'test-secret', OPENAI_BASE_URL: 'unused', OTHER: 'private' }
  const dir = join(home, 'WWG')
  const client = codexImages(env, dir, executable)
  const messages = () => {
    expect(existsSync(join(home, 'methods'))).toBe(false)
    const profiles = join(dir, 'codex-home')
    return readFileSync(join(profiles, readdirSync(profiles)[0], 'methods'), 'utf8').trim().split('\n').map(s => JSON.parse(s))
  }
  return { client, messages, home, env }
}
const prompt = { prompt: '민트색 아이콘', ratio: 'square' } as const

test('연결 확인은 겹치지 않으며 로그인과 지원 여부만 확인하고 생성 요청은 보내지 않는다', async () => {
  const { client, messages, env } = setup()
  expect(Object.keys(imageEnv(env)).sort()).toEqual(['CODEX_HOME', 'PATH', 'USER'])
  const [a, b] = await Promise.all([client.check(), client.check()])
  expect(a.ready && b.ready).toBe(true)
  expect(messages().map(m => m.method)).toEqual(['initialize', 'initialized', 'account/read', 'modelProvider/capabilities/read', 'config/read'])
})

test.each(['account-malformed', 'account-offline', 'init-null', 'init-fail'])('연결 장애나 손상된 응답은 로그인 실패로 안내하지 않는다 (%s)', async mode => {
  const { client, messages } = setup(mode)
  const status = await client.check()
  expect(status.ready).toBe(false)
  expect(status.message).not.toMatch(/로그인|login|secret-test/)
  expect(messages().some(m => m.method === 'thread/start')).toBe(false)
})

test.each(['account-expired', 'account-missing', 'key'])('ChatGPT 인증이 명시적으로 없을 때 로그인 안내를 한다 (%s)', async mode => {
  const { client } = setup(mode)
  const status = await client.check()
  expect(status.ready).toBe(false)
  expect(status.message).toContain('로그인')
  expect(status.message).not.toContain('secret-test')
})

test.each(['key', 'disabled', 'provider'])('API 키 계정, 기능 미지원, 공급자 변경은 생성 전에 차단한다 (%s)', async mode => {
  const { client, messages } = setup(mode)
  await expect(client.generate(prompt, new AbortController().signal, vi.fn())).rejects.toThrow(/ChatGPT|이미지 생성/)
  expect(messages().some(m => m.method === 'turn/start')).toBe(false)
})

test.each(['ok', 'end'])('임시 읽기 전용 대화에서 한 번만 생성하고 다른 요청의 응답은 거른다 (%s)', async mode => {
  const { client, messages } = setup(mode)
  const started = vi.fn()
  const result = await client.generate({ ...prompt, reference: png }, new AbortController().signal, started)
  expect(result).toEqual(png)
  expect(started).toHaveBeenCalledOnce()
  const log = messages()
  expect(log.find(m => m.method === 'thread/start').params).toMatchObject({
    ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never', environments: [], modelProvider: 'openai',
    config: { mcp_servers: { project: { enabled: false } }, plugins: { p: { enabled: false } }, features: { shell_tool: false } },
  })
  const turns = log.filter(m => m.method === 'turn/start')
  expect(turns).toHaveLength(1)
  expect(turns[0].params.input).toMatchObject([
    { type: 'text', text: expect.stringContaining('1:1') },
    { type: 'image', url: 'data:image/png;base64,' + png.toString('base64') },
  ])
  expect(JSON.stringify(log)).not.toContain('test-secret')
})

test.each(['early-item', 'duplicate-turn', 'no-turn', 'early-error', 'early-start', 'early-valid'])('응답 전의 다른 결과와 중복 응답이 있어도 요청한 이미지만 처리한다 (%s)', async mode => {
  const { client, messages } = setup(mode)
  const started = vi.fn()
  await expect(client.generate(prompt, new AbortController().signal, started)).resolves.toEqual(png)
  expect(started).toHaveBeenCalledOnce()
  expect(messages().filter(m => m.method === 'turn/start')).toHaveLength(1)
})

test('잘못된 참조 이미지는 서버를 띄우지 않고 형식을 안내한다', async () => {
  const { client, home } = setup()
  await expect(client.generate({ ...prompt, reference:Buffer.from('bad') }, new AbortController().signal, vi.fn())).rejects.toThrow('PNG')
  expect(existsSync(join(home, 'WWG'))).toBe(false)
})

test.each([['empty', '도착하지'], ['limit', '한도']])('결과 없음과 한도 초과에서 자동 재시도하지 않는다 (%s)', async (mode, reason) => {
  const { client, messages } = setup(mode)
  await expect(client.generate(prompt, new AbortController().signal, vi.fn())).rejects.toThrow(reason)
  expect(messages().filter(m => m.method === 'turn/start')).toHaveLength(1)
  if (mode === 'empty') expect(messages().some(m => m.method === 'turn/interrupt')).toBe(false)
})

test('생성 중 취소는 중단 신호를 한 번만 보내고 이미 취소된 요청도 즉시 거절한다', async () => {
  const { client, messages } = setup('hang')
  const controller = new AbortController()
  await expect(client.generate(prompt, controller.signal, () => controller.abort())).rejects.toThrow('취소')
  await expect(client.generate(prompt, controller.signal, vi.fn())).rejects.toThrow('취소')
  expect(messages().filter(m => m.method === 'turn/interrupt')).toHaveLength(1)
  expect(messages().filter(m => m.method === 'turn/start')).toHaveLength(1)
})

test('파일 경로만 온 결과는 해당 스레드 폴더에 한정하며 잘못된 형식과 경로 이탈을 막는다', async () => {
  const { home } = setup()
  const thread = '81aedd26-33af-4798-9c25-c2e8009cdda7'
  const dir = join(home, 'generated_images', thread)
  mkdirSync(dir, { recursive: true })
  const savedPath = join(dir, 'ok.png')
  writeFileSync(savedPath, png)
  const outside = join(home, 'not-this-thread.png')
  writeFileSync(outside, png)
  const link = join(dir, 'link.png')
  symlinkSync(outside, link)
  const item = { status: 'completed', savedPath }
  await expect(imageBytes(item, home, thread)).resolves.toEqual(png)
  for (const path of [outside, link, '../outside.png']) await expect(imageBytes({ ...item, savedPath: path }, home, thread)).rejects.toThrow()
  await expect(imageBytes({ status: 'completed', result: Buffer.from('not an image').toString('base64') }, home, thread)).rejects.toThrow()
})

test.each(['thread', 'root', 'hard'])('이미지 보관함과 결과 폴더의 링크로 다른 대화 파일을 읽지 않는다 (%s)', async kind => {
  const { home } = setup()
  const id = '81aedd26-33af-4798-9c25-c2e8009cdda7'
  const outside = join(home, 'other')
  const root = join(home, 'generated_images')
  const folder = join(root, id)
  const savedPath = join(folder, 'test.png')
  mkdirSync(join(outside, id), { recursive:true })
  writeFileSync(join(outside, id, 'test.png'), png)
  if (kind === 'root') symlinkSync(outside, root)
  if (kind === 'thread') {
    mkdirSync(root)
    symlinkSync(join(outside, id), folder)
  }
  if (kind === 'hard') {
    mkdirSync(folder, { recursive:true })
    linkSync(join(outside, id, 'test.png'), savedPath)
  }
  await expect(imageBytes({ status:'completed', savedPath }, home, id)).rejects.toThrow('도착하지')
})

test('이미지 직후 도착한 Codex 보고를 받아 컨텍스트와 요청 합계를 구분하고 캐시를 더하지 않는다', async () => {
  const { client, messages } = setup('usage')
  const report = vi.fn()
  await expect(client.generate(prompt, new AbortController().signal, vi.fn(), report)).resolves.toEqual(png)
  expect(report).toHaveBeenCalledOnce()
  expect(report.mock.calls[0][0]).toMatchObject({
    context: { contextTokens: { used: 82, limit: 400000 } },
    turn: { inputTokens: 120, outputTokens: 15, totalTokens: 135, thoughtTokens: 4 },
  })
  expect(messages().filter(m => m.method === 'turn/start')).toHaveLength(1)
})

test('GPT 이미지 응답의 base64 패딩까지 계산해 정확히 50MB까지만 허용한다', async () => {
  const size = 50 * 1024 ** 2
  const data = Buffer.alloc(size)
  png.copy(data)
  const result = data.toString('base64')
  const b = await imageBytes({ status: 'completed', result }, '', '')
  expect(b.length).toBe(size)
  expect(data.equals(b)).toBe(true)
  const extra = result.slice(0, -1) + 'A'
  await expect(imageBytes({ status: 'completed', result: extra }, '', '')).rejects.toThrow('50MB')
})
