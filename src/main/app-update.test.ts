import { EventEmitter } from 'node:events'
import { expect, test, vi } from 'vitest'
import { appUpdates, latestPackage, newerPackage, restartWhenIdle } from './app-update'

const digest = 'a'.repeat(64)
const release = {
  tag_name: 'v0.10.1', draft: false, prerelease: false,
  assets: [{ name: 'WWG-0.10.1-mac-arm64.zip', size: 1234, state: 'uploaded', digest: 'sha256:' + digest,
    browser_download_url: 'https://example.invalid/wrong.zip' }],
}
const pkg = newerPackage('0.9.8', release)!

test('숫자 단위로 비교하고 공식 저장소의 정확한 파일만 내려받는다', () => {
  expect(pkg).toEqual({
    version: '0.10.1', size: 1234, sha256: digest,
    url: 'https://github.com/bangak684/WWG/releases/download/v0.10.1/WWG-0.10.1-mac-arm64.zip',
  })
  expect(newerPackage('0.10.1', release)).toBeNull()
  expect(newerPackage('1.0.0', release)).toBeNull()
  expect(newerPackage('0.10.2', release)).toBeNull()
  expect(newerPackage('0.10.0', release)).toEqual(pkg)
})

test('미리 보기, 비정상 버전, 서명 검증에 필요한 정보가 빠진 파일은 거절한다', () => {
  for (const patch of [{ prerelease: true }, { draft: true }, { tag_name: 'v1.0.0-beta' },
    { tag_name: 'v0.10.1/../../other' }, { tag_name: 'v00.10.1' }, { assets: [] }]) {
    expect(() => newerPackage('0.0.1', { ...release, ...patch })).toThrow()
  }
  for (const patch of [{ state: 'new' }, { name: 'WWG-0.10.1-mac-x64.zip' },
    { digest: null }, { digest: 'sha256:abcdef' }, { size: 0 }, { size: -1 }]) {
    expect(() => newerPackage('0.0.1', { ...release, assets: [{ ...release.assets[0], ...patch }] })).toThrow()
  }
})

test('GitHub 공개 API만 사용하며 네트워크, 요청 제한, 잘못된 응답을 구분한다', async () => {
  const request = vi.fn(async () => Response.json(release))
  expect(await latestPackage('0.0.1', request)).toEqual(pkg)
  expect(request).toHaveBeenCalledWith('https://api.github.com/repos/bangak684/WWG/releases/latest',
    expect.objectContaining({ redirect: 'error', headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'WWG/0.0.1' } }))
  await expect(latestPackage('0.0.1', async () => new Response(null, { status: 429 }))).rejects.toThrow('제한')
  await expect(latestPackage('0.0.1', async () => new Response('html'))).rejects.toThrow('릴리스')
  await expect(latestPackage('0.0.1', async () => { throw Error('offline') })).rejects.toThrow('네트워크')
})

function fixture() {
  const native = Object.assign(new EventEmitter(), { setFeedURL: vi.fn<(o: { url: string }) => void>(), checkForUpdates: vi.fn(), getFeedURL: () => '', quitAndInstall: vi.fn() })
  const latest = vi.fn(async (): Promise<typeof pkg | null> => pkg)
  const restart = vi.fn(async (): Promise<string | undefined> => undefined)
  const send = vi.fn()
  const updates = appUpdates({ native, latest, send, restart })
  return { updates, native, latest, restart, send }
}

test('확인만으로 내려받지 않으며 중복 다운로드와 재시작을 방지한다', async () => {
  const { updates, native, latest, restart } = fixture()
  try {
    await updates.download()
    await Promise.all([updates.check(), updates.check()])
    expect(latest).toHaveBeenCalledTimes(1)
    expect(updates.snapshot()).toMatchObject({ phase: 'available', version: pkg.version })
    expect(native.checkForUpdates).not.toHaveBeenCalled()
    await Promise.all([updates.download(), updates.download(), updates.check(), updates.apply()])
    expect(native.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(restart).not.toHaveBeenCalled()
    const url = native.setFeedURL.mock.calls[0][0].url
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}$/)
    expect((await fetch(new URL('/', url))).status).toBe(404)
    expect((await fetch(url, { method: 'POST' })).status).toBe(404)
    expect(await (await fetch(url)).json()).toEqual({ url: pkg.url, name: pkg.version, size: pkg.size, sha256: digest })
    native.emit('update-downloaded')
    expect(updates.snapshot().phase).toBe('ready')
    await expect(fetch(url)).rejects.toThrow()
    restart.mockResolvedValueOnce('작업 중')
    await updates.apply()
    expect(updates.snapshot()).toMatchObject({ phase: 'ready', issue: '작업 중' })
    restart.mockResolvedValueOnce('')
    await updates.apply()
    expect(updates.snapshot().phase).toBe('ready')
    await Promise.all([updates.apply(), updates.apply()])
    expect(restart).toHaveBeenCalledTimes(3)
    expect(updates.snapshot().phase).toBe('restarting')
  } finally { updates.close() }
})

test('다운로드 검증 실패와 확인 오류에서 재시도할 수 있다', async () => {
  const { updates, native, latest, restart } = fixture()
  await updates.check()
  await updates.download()
  native.emit('error', Error('signature'))
  native.emit('update-downloaded')
  await updates.apply()
  expect(restart).not.toHaveBeenCalled()
  expect(updates.snapshot().phase).toBe('error')
  latest.mockRejectedValueOnce(Error('offline'))
  await updates.check()
  expect(updates.snapshot()).toMatchObject({ phase: 'error', issue: 'offline' })
  latest.mockResolvedValueOnce(null)
  await updates.check()
  expect(updates.snapshot().phase).toBe('current')
  await updates.download()
  expect(native.checkForUpdates).toHaveBeenCalledTimes(1)
})

test('개발 환경은 확인, 설치와 재시작을 모두 건너뛴다', async () => {
  const latest = vi.fn(), restart = vi.fn()
  const updates = appUpdates({ native: null, latest, restart, send: vi.fn() })
  await updates.check()
  await updates.download()
  await updates.apply()
  expect(updates.snapshot().phase).toBe('disabled')
  expect(latest).not.toHaveBeenCalled()
  expect(restart).not.toHaveBeenCalled()
})

test('재시작 확인 도중 시작된 작업과 초안 저장 실패를 다시 검사한다', async () => {
  const actions = {
    blocked: vi.fn<() => string | undefined>(), confirm: vi.fn(async () => true),
    drain: vi.fn(async () => {}), install: vi.fn(),
  }
  actions.blocked.mockReturnValueOnce('전송 대기')
  expect(await restartWhenIdle(actions)).toBe('전송 대기')
  expect(actions.confirm).not.toHaveBeenCalled()
  actions.confirm.mockResolvedValueOnce(false)
  expect(await restartWhenIdle(actions)).toBe('')
  expect(actions.drain).not.toHaveBeenCalled()
  for (const reason of ['새 작업', '초안 저장 실패']) {
    actions.blocked.mockReturnValueOnce(undefined).mockReturnValueOnce(reason)
    expect(await restartWhenIdle(actions)).toBe(reason)
  }
  expect(actions.drain).toHaveBeenCalledTimes(2)
  expect(actions.install).not.toHaveBeenCalled()
  await restartWhenIdle(actions)
  expect(actions.install).toHaveBeenCalledTimes(1)
})
