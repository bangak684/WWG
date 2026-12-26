import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { EventEmitter } from 'node:events'
import { expect, test, vi } from 'vitest'
import manifest from '../../package.json'
import { appUpdates, latestPackage, newerPackage, restartWhenIdle, updateChannels } from './app-update'
import { GitUpdateError, parseStableRef, sourceVersion, type GitUpdates } from './git-update'

const digest = 'a'.repeat(64)
const release = {
  tag_name: 'v0.11.0', draft: false, prerelease: false,
  assets: [{ name: 'WWG-0.11.0-mac-arm64.zip', size: 1234, state: 'uploaded', digest: 'sha256:' + digest,
    browser_download_url: 'https://example.invalid/wrong.zip' }],
}
const pkg = newerPackage('0.9.0', release)!
const patch = {
  name: 'WWG-0.10.0-to-0.11.0-mac-arm64.delta', state: 'uploaded', size: 617,
  digest: 'sha256:' + 'b'.repeat(64), browser_download_url: 'https://example.invalid/wrong.delta',
}
const withPatch = { ...release, assets: [...release.assets, patch] }
const delta = {
  from_version: '0.10.0', size: patch.size, sha256: 'b'.repeat(64),
  url: 'https://github.com/bangak684/WWG/releases/download/v0.11.0/' + patch.name,
}

test('숫자 단위로 비교하고 공식 저장소의 정확한 파일만 내려받는다', () => {
  expect(pkg).toEqual({
    version: '0.11.0', size: 1234, sha256: digest,
    url: 'https://github.com/bangak684/WWG/releases/download/v0.11.0/WWG-0.11.0-mac-arm64.zip',
  })
  expect(newerPackage('0.11.0', release)).toBeNull()
  expect(newerPackage('1.0.0', release)).toBeNull()
  expect(newerPackage('0.12.0', release)).toBeNull()
  expect(newerPackage('0.10.0', release)).toEqual(pkg)
})

test('미리 보기, 비정상 버전, 서명 검증에 필요한 정보가 빠진 파일은 거절한다', () => {
  for (const patch of [{ prerelease: true }, { draft: true }, { tag_name: 'v1.0.0-beta' },
    { tag_name: 'v0.11.1' }, { tag_name: 'v0.11.0/../../other' }, { tag_name: 'v00.11.0' }, { assets: [] }]) {
    expect(() => newerPackage('0.0.1', { ...release, ...patch })).toThrow()
  }
  for (const patch of [{ state: 'new' }, { name: 'WWG-0.11.0-mac-x64.zip' },
    { digest: null }, { digest: 'sha256:abcdef' }, { size: 0 }, { size: -1 }, { size: Number.MAX_SAFE_INTEGER + 1 }]) {
    expect(() => newerPackage('0.0.1', { ...release, assets: [{ ...release.assets[0], ...patch }] })).toThrow()
  }
})

test('배포 도구와 같은 다음 버전만 허용하고 같은 부 버전 안에서도 번호를 건너뛰지 않는다', () => {
  for (const [to, allowed] of [['0.11.0', true], ['0.12.0', false], ['1.0.0', true], ['1.0.1', false]] as const) {
    const assets = [
      { ...release.assets[0], name: 'WWG-' + to + '-mac-arm64.zip' },
      { ...patch, name: 'WWG-0.10.0-to-' + to + '-mac-arm64.delta' },
    ]
    const next = newerPackage('0.10.0', { ...release, tag_name: 'v' + to, assets })
    expect(next?.version).toBe(to)
    expect(Boolean(next?.delta)).toBe(allowed)
  }
  expect(newerPackage('0.10.0', { ...withPatch, tag_name: '0.11.0' })?.delta).toBeUndefined()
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

test('실행 중인 CFBundleVersion이 정확히 일치할 때만 공식 패치를 제공한다', async () => {
  const request = async () => Response.json(withPatch)
  const latest = (readVersion: () => Promise<string>) => latestPackage('0.10.0', request, readVersion)
  expect(await latest(async () => '0.10.0')).toEqual({ ...pkg, delta })
  expect(await latest(async () => '0.10.0.1')).toEqual(pkg)
  expect(await latest(async () => '0.10.0 ')).toEqual(pkg)
  expect(await latest(async () => { throw Error('Info.plist') })).toEqual(pkg)
})

test('잘못된 선택 파일과 건너뛴 버전은 ZIP만 사용하며, 패치가 ZIP을 대신할 수 없다', () => {
  for (const change of [
    { name: patch.name.replace('0.10.0', '0.9.9') }, { name: patch.name.replace('0.11.0', '0.12.0') },
    { name: patch.name.replace('arm64', 'x64') }, { name: patch.name + '/other' }, { state: 'new' },
    { digest: null }, { digest: 123 }, { digest: 'sha256:' + 'g'.repeat(64) }, { digest: patch.digest + 'a' },
    { size: '123' }, { size: 0 }, { size: -1 }, { size: 1.5 }, { size: pkg.size }, { size: pkg.size + 1 },
  ]) {
    expect(newerPackage('0.10.0', { ...release, assets: [...release.assets, { ...patch, ...change }, null] })).toEqual(pkg)
  }
  const skipped = { ...patch, name: 'WWG-0.9.0-to-0.11.0-mac-arm64.delta' }
  expect(newerPackage('0.9.0', { ...release, assets: [...release.assets, skipped] })).toEqual(pkg)
  expect(newerPackage('0.10.0', { ...release, assets: [...withPatch.assets, patch] })).toEqual(pkg)
  expect(() => newerPackage('0.10.0', { ...release, assets: [patch] })).toThrow('ZIP')
  expect(() => newerPackage('0.10.0', { ...release, assets: [patch, { ...release.assets[0], digest: null }] })).toThrow('SHA-256')
})

function fixture(channels: ReturnType<typeof updateChannels> = { initial: 'stable', save: vi.fn() }, git?: GitUpdates) {
  const native = Object.assign(new EventEmitter(), { setFeedURL: vi.fn<(o: { url: string }) => void>(), checkForUpdates: vi.fn(), getFeedURL: () => '', quitAndInstall: vi.fn() })
  const latest = vi.fn(async (): Promise<typeof pkg | null> => pkg)
  const restart = vi.fn(async (): Promise<string | undefined> => undefined)
  const send = vi.fn()
  const updates = appUpdates({ native, latest, send, restart, channels, git })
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

test('피드 한 건에 ZIP과 패치를 함께 보내며 최종 검증 오류 뒤에는 자동 재시도하지 않는다', async () => {
  const { updates, native, latest, restart } = fixture()
  latest.mockResolvedValueOnce(newerPackage('0.10.0', withPatch))
  try {
    await updates.check()
    expect(updates.snapshot()).toEqual({
      channel: 'stable', phase: 'available', checkedAt: expect.any(Number), version: pkg.version, size: pkg.size,
      delta: { size: patch.size, savingsPercent: 50 },
    })
    await Promise.all([updates.download(), updates.download()])
    const { url } = native.setFeedURL.mock.calls[0][0]
    expect(await (await fetch(url)).json()).toEqual({ url: pkg.url, name: pkg.version, size: pkg.size, sha256: digest, delta })
    native.emit('error', Error('The downloaded file is 10 bytes, expected 1234.'))
    native.emit('update-not-available')
    native.emit('update-downloaded')
    await updates.download()
    await updates.apply()
    expect(updates.snapshot()).toMatchObject({ phase: 'error', issue: expect.stringContaining('SHA-256') })
    expect(updates.snapshot().delta).toBeUndefined()
    await expect(fetch(url)).rejects.toThrow()
    expect(native.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(restart).not.toHaveBeenCalled()
    await updates.check()
    expect(updates.snapshot()).not.toHaveProperty('delta')
  } finally { updates.close() }
})

test('네이티브 완료 알림은 어떤 파일을 받았는지 확정하지 않는다', async () => {
  const { updates, native, latest } = fixture()
  latest.mockResolvedValueOnce(newerPackage('0.10.0', withPatch))
  try {
    await updates.check()
    await updates.download()
    expect(updates.snapshot().delta?.size).toBe(patch.size)
    native.emit('update-downloaded')
    expect(updates.snapshot().phase).toBe('ready')
    expect(updates.snapshot().delta).toBeUndefined()
    expect(native.checkForUpdates).toHaveBeenCalledTimes(1)
  } finally { updates.close() }
})

test('피드가 열리기 전에 종료하면 뒤늦게 네이티브 다운로드를 시작하지 않는다', async () => {
  const { updates, native } = fixture()
  await updates.check()
  const pending = updates.download()
  updates.close()
  await pending
  try { expect(native.setFeedURL).not.toHaveBeenCalled() } finally { updates.close() }
})

test('피드를 설정하는 중 네이티브 오류가 발생하면 다운로드를 시작하지 않는다', async () => {
  const { updates, native } = fixture()
  native.setFeedURL.mockImplementationOnce(() => { native.emit('error', Error('code signature')) })
  await updates.check()
  await updates.download()
  expect(updates.snapshot()).toMatchObject({ phase: 'error', issue: expect.stringContaining('서명') })
  expect(native.checkForUpdates).not.toHaveBeenCalled()
})

test('개발 환경은 확인, 설치와 재시작을 모두 건너뛴다', async () => {
  const latest = vi.fn(), restart = vi.fn()
  const updates = appUpdates({ native: null, latest, restart, send: vi.fn(), channels: { initial: 'stable', save: vi.fn() } })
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

function preview(version: string) {
  return { ...release, tag_name: 'v' + version, prerelease: true,
    assets: [{ ...release.assets[0], name: 'WWG-' + version + '-mac-arm64.zip' }] }
}

test('테스트 채널은 정규판과 분리해 0.11.9, 0.11.10, 0.11.11을 숫자로 비교한다', async () => {
  const newest = preview('0.11.11')
  const invalid = preview('0.11.12')
  const list = [
    { ...invalid, draft: true }, { ...invalid, prerelease: false }, preview('0.11.9'),
    preview('0.11.012'), preview('0.11.12-test.2'), preview('0.2.1'), preview('0.12.1'), preview('0.0.99'), preview('0.1.0'),
    release, newest, preview('0.11.10'), null,
  ]
  const request = vi.fn(async (input: Parameters<typeof fetch>[0]) => Response.json(
    String(input).endsWith('/latest') ? release : list))
  expect(await latestPackage('0.11.0', request)).toBeNull()
  expect(request).toHaveBeenCalledTimes(1)
  const found = await latestPackage('0.11.0', request, undefined, 'test')
  expect(request).toHaveBeenCalledWith('https://api.github.com/repos/bangak684/WWG/releases?per_page=100', expect.anything())
  expect(found).toEqual({ version: '0.11.11', sha256: digest, size: 1234,
    url: 'https://github.com/bangak684/WWG/releases/download/v0.11.11/WWG-0.11.11-mac-arm64.zip' })
  expect(newerPackage('0.11.9', release, [preview('0.11.10')])?.version).toBe('0.11.10')
  expect(newerPackage('0.11.10', release, list)?.version).toBe('0.11.11')
  expect(newerPackage('0.11.11', release, list)).toBeNull()
  expect(newerPackage('0.11.12', release, list)).toBeNull()
  expect(() => newerPackage('0.11.9', newest)).toThrow()
  expect(() => newerPackage('0.11.9', release, {})).toThrow('테스트')
  expect(() => newerPackage('0.11.9', release, [{ ...newest, assets: [] }])).toThrow('ZIP')
  expect(() => newerPackage('0.11.9', release, [{ ...newest, assets: [...newest.assets, ...newest.assets] }])).toThrow('ZIP')
})

function regular(version: string) {
  return { ...preview(version), prerelease: false }
}

test('정규판의 마지막 번호만 올리고 새 정규판에 맞춰 테스트 번호를 다시 시작한다', () => {
  const base = regular('0.2.0')
  const first = preview('0.2.1')
  const old = preview('0.0.9')
  const next = regular('0.3.0')
  expect(newerPackage('0.2.0', base, [first, old])?.version).toBe('0.2.1')
  expect(newerPackage('0.2.1', base, [preview('0.2.2')])?.version).toBe('0.2.2')
  expect(newerPackage('0.2.0', base, [old, preview('0.3.1')])).toBeNull()
  expect(newerPackage('0.2.1', base, [])).toBeNull()
  expect(newerPackage('0.2.1', base)?.version).toBe('0.2.0')
  expect(newerPackage('0.3.1', base)).toBeNull()
  expect(newerPackage('0.2.11', next, [preview('0.2.99')])?.version).toBe('0.3.0')
  expect(newerPackage('0.3.0', next, [preview('0.2.99'), preview('0.3.1')])?.version).toBe('0.3.1')
  expect(newerPackage('0.3.1', next, [preview('0.3.1')])).toBeNull()
  expect(newerPackage('0.2.1', regular('1.0.0'), [first])?.version).toBe('1.0.0')
  expect(newerPackage('1.0.0', regular('1.0.1'), [first])?.version).toBe('1.0.1')
})

test('기존 테스트판을 읽되 새 테스트 대상으로 재사용하지 않는다', () => {
  const base = regular('0.2.0')
  expect(newerPackage('0.0.6', base)?.version).toBe('0.2.0')
  expect(newerPackage('0.0.9', base, [preview('0.0.10')])).toBeNull()
  expect(newerPackage('0.0.9', base, [preview('0.2.1')])?.version).toBe('0.2.1')
  expect(newerPackage('0.0.9', base)?.version).toBe('0.2.0')
  expect(newerPackage('0.0.9', regular('0.0.6'))).toBeNull()
  expect(newerPackage('0.0.9', regular('0.3.0'), [])?.version).toBe('0.3.0')
})

test('정규판에서 첫 테스트판으로 갈 때도 일치하는 차등 패치를 선택한다', () => {
  const first = preview('0.2.1')
  const name = 'WWG-0.2.0-to-0.2.1-mac-arm64.delta'
  const tests = [{ ...first, assets: [...first.assets, { ...patch, name }] }]
  expect(newerPackage('0.2.0', regular('0.2.0'), tests)?.delta).toMatchObject({
    from_version: '0.2.0', url: 'https://github.com/bangak684/WWG/releases/download/v0.2.1/' + name,
  })
  expect(newerPackage('0.2.0', regular('0.2.0'), [first])?.delta).toBeUndefined()
  expect(newerPackage('0.0.9', regular('0.2.0'), tests)?.delta).toBeUndefined()
})

test('테스트판의 다음 빌드와 다음 정규판에서 설치본과 일치하는 패치만 사용한다', () => {
  const test = preview('0.2.2')
  const next = regular('0.3.0')
  const deltaFor = (from: string, to: string) => ({ ...patch, name: 'WWG-' + from + '-to-' + to + '-mac-arm64.delta' })
  const tests = [{ ...test, assets: [...test.assets, deltaFor('0.2.1', '0.2.2')] }]
  expect(newerPackage('0.2.1', regular('0.2.0'), tests)?.delta?.from_version).toBe('0.2.1')
  expect(newerPackage('0.2.0', regular('0.2.0'), tests)?.delta).toBeUndefined()
  const stable = { ...next, assets: [...next.assets, deltaFor('0.2.0', '0.3.0'), deltaFor('0.2.2', '0.3.0')] }
  expect(newerPackage('0.2.0', stable)?.delta?.from_version).toBe('0.2.0')
  expect(newerPackage('0.2.2', stable, tests)?.delta?.from_version).toBe('0.2.2')
  expect(newerPackage('0.2.1', stable, tests)?.delta).toBeUndefined()
})

test('테스트판 패치는 macOS 빌드 번호와 연속된 테스트 번호가 일치할 때만 사용한다', async () => {
  const next = preview('0.11.10')
  const name = 'WWG-0.11.9-to-0.11.10-mac-arm64.delta'
  const testRelease = { ...next, assets: [...next.assets, { ...patch, name }] }
  const request = async (input: Parameters<typeof fetch>[0]) =>
    Response.json(String(input).endsWith('/latest') ? release : [testRelease])
  const check = (bundle: string) => latestPackage('0.11.9', request, async () => bundle, 'test')
  expect((await check('0.11.9'))?.delta).toMatchObject({ from_version: '0.11.9',
    url: 'https://github.com/bangak684/WWG/releases/download/v0.11.10/' + name })
  expect((await check('0.11.8'))?.delta).toBeUndefined()
  expect(newerPackage('0.10.0', release, [testRelease])?.delta).toBeUndefined()
})

test('채널을 설정 파일에 저장하고 손상된 설정과 잘못된 IPC 입력은 정규 채널을 유지한다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wwg-updates-'))
  try {
    const file = join(dir, 'update-channel.json')
    expect(updateChannels(file).initial).toBe('stable')
    writeFileSync(file, '"nightly"')
    const { updates, latest } = fixture(updateChannels(file))
    await expect(updates.setChannel('anything')).rejects.toThrow('채널')
    expect(updates.snapshot().channel).toBe('stable')
    await updates.setChannel('test')
    expect(latest).toHaveBeenCalledWith('test')
    const reloaded = fixture(updateChannels(file))
    expect(reloaded.updates.snapshot().channel).toBe('test')
    await reloaded.updates.setChannel('stable')
    expect(updateChannels(file).initial).toBe('stable')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('채널 전환 시 지난 조회의 성공과 오류, 다운로드 후보를 모두 폐기한다', async () => {
  for (const fail of [true, false]) {
    const { updates, latest, native } = fixture()
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    latest.mockImplementationOnce(async () => {
      await pending
      if (fail) throw Error('offline')
      return newerPackage('0.11.0', release, [preview('0.11.10')])
    }).mockResolvedValueOnce(null)
    const first = updates.setChannel('test')
    expect(updates.snapshot()).toMatchObject({ channel: 'test', phase: 'checking' })
    await updates.setChannel('stable')
    finish()
    await first
    expect(updates.snapshot()).toMatchObject({ channel: 'stable', phase: 'current' })
    await updates.download()
    expect(native.checkForUpdates).not.toHaveBeenCalled()
  }
})

test('다운로드 중과 재시작 대기 중에는 채널을 잠그고, 저장 실패 시 이전 선택을 유지한다', async () => {
  const save = vi.fn().mockImplementationOnce(() => { throw Error('저장 실패') })
  const { updates, native } = fixture({ initial: 'stable', save })
  try {
    await updates.check()
    await expect(updates.setChannel('test')).rejects.toThrow('저장 실패')
    expect(updates.snapshot()).toMatchObject({ channel: 'stable', phase: 'available' })
    await updates.download()
    await expect(updates.setChannel('test')).rejects.toThrow('적용')
    native.emit('update-downloaded')
    await expect(updates.setChannel('test')).rejects.toThrow('적용')
    expect(save).toHaveBeenCalledTimes(1)
    expect(updates.snapshot()).toMatchObject({ channel: 'stable', phase: 'ready' })
  } finally { updates.close() }
})

const commit = 'c'.repeat(40)
const installed = 'b'.repeat(40)
const gitChannel = { initial: 'git' as const, save: vi.fn() }

test('Git 채널은 stable의 정확한 해시만 비교하고 기존 앱으로 되돌아가는 소스를 거부한다', () => {
  const ref = commit + '\trefs/heads/stable'
  expect(parseStableRef(ref, installed)).toBe(commit)
  expect(parseStableRef(ref, commit)).toBeNull()
  for (const bad of ['', ref.slice(1), ref + '\n' + ref, ref + '/other', ref.replace('stable', 'main')]) {
    expect(() => parseStableRef(bad, installed)).toThrow('stable')
  }
  const info = { name: 'wwg', version: '0.2.11', wwgGitUpdate: 1 }
  expect(sourceVersion(info)).toBe('0.2.11')
  for (const bad of [null, {}, { ...info, name: 'other' }, { ...info, wwgGitUpdate: undefined }, { ...info, version: '../1' }]) {
    expect(() => sourceVersion(bad)).toThrow('지원')
  }
})

test('Git에서 배포 채널로 돌아갈 때 버전이 같아도 전체 ZIP만 선택한다', () => {
  expect(newerPackage(pkg.version, release, undefined, true)).toEqual(pkg)
  expect(newerPackage('0.10.0', withPatch, undefined, true)).toEqual(pkg)
  expect(newerPackage('0.11.13', release, [preview('0.11.10')], true)?.version).toBe('0.11.10')
})

test('푸시된 커밋을 확인만 하고 승인 전에는 빌드하지 않는다. 취소·실패 후 재시도가 가능하다', async () => {
  const prepare = vi.fn<GitUpdates['prepare']>().mockResolvedValueOnce(null).mockRejectedValueOnce(new GitUpdateError('stable이 변경됐습니다.'))
  const git = { installed, check: vi.fn(async (): Promise<string | null> => commit), prepare }
  const { updates, latest, native } = fixture(gitChannel, git)
  await updates.check()
  expect(updates.snapshot()).toMatchObject({ phase: 'available', commit, installedCommit: installed })
  expect(latest).not.toHaveBeenCalled()
  expect(prepare).not.toHaveBeenCalled()
  await updates.download()
  expect(updates.snapshot().phase).toBe('available')
  await updates.download()
  expect(updates.snapshot()).toMatchObject({ phase: 'error', issue: 'stable이 변경됐습니다.' })
  expect(native.checkForUpdates).not.toHaveBeenCalled()
  git.check.mockResolvedValueOnce(null)
  await updates.check()
  expect(updates.snapshot()).toMatchObject({ phase: 'current', installedCommit: installed })
  expect(updates.snapshot().commit).toBeUndefined()
  await updates.setChannel('stable')
  expect(latest).toHaveBeenCalledWith('stable')
  expect(updates.snapshot().installedCommit).toBe(installed)
})

test.each([
  { build: '배포본', installedCommit: undefined },
  { build: 'Git 빌드', installedCommit: installed },
])('$build에서 같은 버전의 새 커밋을 릴리스 조회 없이 확인하고 서명 검증 후 적용한다', async ({ installedCommit }) => {
  const version = sourceVersion(manifest)
  const dir = mkdtempSync(join(tmpdir(), 'wwg-git-feed-'))
  const channelFile = join(dir, 'update-channel.json')
  const path = join(dir, 'test.zip')
  writeFileSync(path, 'zip')
  const dispose = vi.fn(async () => {})
  const prepare = vi.fn<GitUpdates['prepare']>(async (_, report) => {
    report('빌드 중')
    return { version, path, size: 3, sha256: digest, dispose }
  })
  const check = async () => parseStableRef(commit + '\trefs/heads/stable', installed)
  const { updates, native, send, latest, restart } = fixture(updateChannels(channelFile), { installed: installedCommit, check, prepare })
  try {
    await updates.setChannel('git')
    expect(updateChannels(channelFile).initial).toBe('git')
    expect(updates.snapshot()).toMatchObject({ phase: 'available', channel: 'git', commit })
    expect(updates.snapshot().installedCommit).toBe(installedCommit)
    expect(latest).not.toHaveBeenCalled()
    expect(prepare).not.toHaveBeenCalled()
    await Promise.all([updates.download(), updates.download()])
    expect(prepare).toHaveBeenCalledExactlyOnceWith(commit, expect.any(Function), expect.any(AbortSignal))
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ progress: '빌드 중' }))
    await expect(updates.setChannel('stable')).rejects.toThrow('채널')
    const feed = native.setFeedURL.mock.calls[0][0].url
    const zip = await (await fetch(feed)).json() as { url: string }
    expect(zip).toEqual({ url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{48}\.zip$/), sha256: digest, size: 3, name: manifest.version })
    expect((await fetch(zip.url, { method: 'HEAD' })).headers.get('content-length')).toBe('3')
    expect((await fetch(zip.url, { method: 'POST' })).status).toBe(404)
    expect((await fetch(zip.url + '/etc')).status).toBe(404)
    expect(await (await fetch(zip.url)).text()).toBe('zip')
    expect(dispose).not.toHaveBeenCalled()
    await updates.apply()
    expect(restart).not.toHaveBeenCalled()
    native.emit('update-downloaded')
    expect(dispose).toHaveBeenCalledOnce()
    expect(updates.snapshot()).toMatchObject({ phase: 'ready', commit, version: manifest.version })
    await expect(fetch(zip.url)).rejects.toThrow()
    await updates.apply()
    expect(restart).toHaveBeenCalledOnce()
  } finally { updates.close(); rmSync(dir, { recursive: true, force: true }) }
})

test('Git 빌드의 서명이 거부되면 ZIP을 정리하고 뒤늦은 완료 알림으로도 적용하지 않는다', async () => {
  const dispose = vi.fn(async () => {})
  const prepare = async () => ({ version: manifest.version, path: 'unused', sha256: digest, size: 1, dispose })
  const { updates, native, restart } = fixture(gitChannel, { installed, check: async () => commit, prepare })
  try {
    await updates.check()
    await updates.download()
    native.emit('error', Error('code signature'))
    native.emit('update-downloaded')
    await updates.apply()
    expect(updates.snapshot()).toMatchObject({ phase: 'error', issue: expect.stringContaining('서명') })
    expect(dispose).toHaveBeenCalledOnce()
    expect(restart).not.toHaveBeenCalled()
  } finally { updates.close() }
})

test('빌드 도중 앱이 종료되면 프로세스를 취소하고 늦게 완성된 ZIP도 정리한다', async () => {
  const dispose = vi.fn(async () => {})
  const prepare = vi.fn<GitUpdates['prepare']>(async () => ({ version: pkg.version, path: 'unused', sha256: digest, size: 1, dispose }))
  const { updates, native } = fixture(gitChannel, { installed, check: async () => commit, prepare })
  await updates.check()
  const pending = updates.download()
  expect(updates.building()).toBe(true)
  updates.close()
  await pending
  expect(prepare.mock.calls[0][2].aborted).toBe(true)
  expect(dispose).toHaveBeenCalledOnce()
  expect(native.setFeedURL).not.toHaveBeenCalled()
})
