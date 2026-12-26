import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { canSwitchUpdateChannel, isUpdateChannel, type AppUpdate, type ReleaseChannel, type UpdateChannel } from '../shared/app-update'
import { canPatch, compareVersions, testFor, updateVersion } from '../shared/update-version'
import { GitUpdateError, type GitUpdates, type LocalZip } from './git-update'
import { loadJson, saveJson } from './json-file'

const repository = 'bangak684/WWG'
const releaseSchema = z.object({
  tag_name: z.string(), draft: z.literal(false), prerelease: z.boolean(),
  assets: z.array(z.unknown()),
})
const assetSchema = z.object({
  state: z.literal('uploaded'), size: z.number().int().positive(), digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
})
type Download = { url: string; sha256: string; size: number }
type Package = Download & { version: string; delta?: Download & { from_version: string } }

// 선택 파일의 오류가 정상 ZIP을 막지 않도록 이름별로 검증한다. 외부에서 받은 URL은 쓰지 않는다.
function releaseFile(assets: unknown[], tag: string, name: string): Download | undefined {
  const matches = assets.filter(a => a && typeof a === 'object' && 'name' in a && a.name === name)
  if (matches.length !== 1) return
  const asset = assetSchema.safeParse(matches[0])
  if (!asset.success) return
  return { size: asset.data.size, sha256: asset.data.digest.slice(7),
    url: 'https://github.com/' + repository + '/releases/download/' + tag + '/' + name }
}

function parseRelease(data: unknown) {
  const parsed = releaseSchema.safeParse(data)
  if (!parsed.success) return
  const { tag_name: tag, prerelease, assets } = parsed.data
  const version = updateVersion(tag.replace(/^v/, ''))
  // GitHub의 공개 구분과 버전 표기가 모두 일치할 때만 대상이 된다.
  if (!version || prerelease !== version.test || (prerelease && !tag.startsWith('v'))) return
  return { version, assets, tag }
}

export function newerPackage(current: string, data: unknown, tests?: unknown, fromGit = false): Package | null {
  const installed = updateVersion(current)
  if (!installed) throw Error('WWG 버전 형식을 확인해 주세요.')
  const stable = parseRelease(data)
  if (!stable || stable.version.test) throw Error('GitHub 정규 릴리스 정보를 확인할 수 없습니다.')
  let chosen = stable
  if (tests !== undefined) {
    if (!Array.isArray(tests)) throw Error('GitHub 테스트 릴리스 정보를 확인할 수 없습니다.')
    for (const entry of tests) {
      const candidate = parseRelease(entry)
      if (candidate && testFor(stable.version, candidate.version) && compareVersions(candidate.version, chosen.version) > 0) {
        chosen = candidate
      }
    }
    // 기존 0.0.x 테스트판은 0.2.0 이후에 나왔다. 전환판이 있을 때까지 원래 정규판을 다시 권하지 않는다.
    if (!fromGit && installed.test && installed.minor === 0 && chosen.version.value === '0.2.0') return null
  }
  // 테스트 채널에서 목록이 비어도 자동으로 낮은 버전을 권하지 않는다.
  const returnToStable = tests === undefined && testFor(stable.version, installed)
  if (!fromGit && !returnToStable && compareVersions(chosen.version, installed) <= 0) return null
  const { tag, assets, version: target } = chosen
  const version = target.value
  const zip = releaseFile(assets, tag, 'WWG-' + version + '-mac-arm64.zip')
  if (!zip) throw Error('새 버전의 Apple Silicon용 ZIP 또는 SHA-256이 아직 준비되지 않았습니다.')
  const pkg: Package = { version, ...zip }
  // 같은 버전으로 빌드한 Git 앱도 릴리스 원본과 파일이 달라 패치를 적용할 수 없다.
  if (!fromGit && tag === 'v' + version && canPatch(installed, target)) {
    const patch = releaseFile(assets, tag, 'WWG-' + current + '-to-' + version + '-mac-arm64.delta')
    if (patch && patch.size < zip.size) pkg.delta = { from_version: installed.value, ...patch }
  }
  return pkg
}

// app.getVersion()과 CFBundleVersion은 다를 수 있다. -n으로 원문 그대로 비교한다.
async function runningBundleVersion() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || !process.resourcesPath) return
  const { stdout } = await promisify(execFile)('/usr/bin/plutil', [
    '-extract', 'CFBundleVersion', 'raw', '-expect', 'string', '-n', '--', join(process.resourcesPath, '..', 'Info.plist'),
  ], { timeout: 2000, maxBuffer: 1024 })
  return stdout
}

async function fetchRelease(current: string, request: typeof fetch, path: string) {
  const response = await request('https://api.github.com/repos/' + repository + '/releases' + path, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'WWG/' + current },
    redirect: 'error', signal: AbortSignal.timeout(15_000),
  }).catch(() => { throw Error('GitHub에 연결할 수 없습니다. 네트워크를 확인하고 다시 시도하세요.') })
  if (!response.ok) {
    if (response.status === 403 || response.status === 429) throw Error('GitHub 요청이 제한되었습니다. 잠시 후 다시 확인하세요.')
    throw Error('GitHub에서 릴리스를 확인하지 못했습니다. (HTTP ' + response.status + ')')
  }
  return response.json().catch(() => null)
}

export async function latestPackage(current: string, request = fetch, readVersion = runningBundleVersion, channel: ReleaseChannel = 'stable', fromGit = false) {
  // 정규 채널에는 사전판 목록을 요청하지 않는다. 테스트 채널도 더 새 정규판은 놓치지 않는다.
  const [stable, tests] = await Promise.all([
    fetchRelease(current, request, '/latest'),
    channel === 'test' ? fetchRelease(current, request, '?per_page=100') : undefined,
  ])
  const pkg = newerPackage(current, stable, tests, fromGit)
  if (pkg?.delta && await readVersion().catch(() => undefined) !== pkg.delta.from_version) delete pkg.delta
  return pkg
}

// Squirrel.Mac은 업데이트 피드 URL을 받는다. 확인한 항목 하나만 임시 루프백에서 제공한다.
// 패치 검증·적용에 실패하면 Squirrel이 같은 요청에서 ZIP으로 전환하고 앱 서명을 검사한다.
// https://github.com/electron/electron/blob/v45.7.0/docs/api/auto-updater.md#macos
async function openFeed(pkg: Package | LocalZip) {
  const path = '/' + randomBytes(24).toString('hex')
  const zipPath = '/' + randomBytes(24).toString('hex') + '.zip'
  let root = ''
  const server = createServer((req, res) => {
    if ('path' in pkg && req.url === zipPath && (req.method === 'GET' || req.method === 'HEAD')) {
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': pkg.size, 'Cache-Control': 'no-store', Connection: 'close' })
      if (req.method === 'HEAD') { res.end(); return }
      const file = createReadStream(pkg.path)
      res.once('close', () => file.destroy())
      file.on('error', () => res.destroy()).pipe(res)
      return
    }
    if (req.method !== 'GET' || req.url !== path) { res.writeHead(404).end(); return }
    const { sha256, size, version } = pkg
    const url = 'path' in pkg ? root + zipPath : pkg.url
    const delta = 'delta' in pkg ? pkg.delta : undefined
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' })
    res.end(JSON.stringify({ url, name: version, sha256, size, delta }))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') { server.close(); throw Error('업데이트를 준비하지 못했습니다.') }
  root = 'http://127.0.0.1:' + address.port
  return { url: root + path, close() { server.close(); server.closeAllConnections() } }
}

export function updateChannels(file: string) {
  return {
    initial: loadJson(file, isUpdateChannel, 'stable'),
    save: (channel: UpdateChannel) => saveJson(file, channel),
  }
}

type Dependencies = {
  channels: ReturnType<typeof updateChannels>
  native: Pick<Electron.AutoUpdater, 'on' | 'setFeedURL' | 'checkForUpdates'> | null
  latest: (channel: ReleaseChannel) => Promise<Package | null>
  git?: GitUpdates
  send: (state: AppUpdate) => void
  restart: () => Promise<string | undefined>
}

// 확인창을 열어 둔 동안 예약 실행이 시작되거나 초안 저장이 실패할 수 있다.
export async function restartWhenIdle(actions: {
  blocked: () => string | undefined
  confirm: () => Promise<boolean>
  drain: () => Promise<void>
  install: () => void
}) {
  const issue = actions.blocked()
  if (issue) return issue
  if (!await actions.confirm()) return ''
  await actions.drain()
  const blocked = actions.blocked()
  if (blocked) return blocked
  actions.install()
}

export function appUpdates({ native, latest, send, restart, channels, git }: Dependencies) {
  let channel = channels.initial
  let checkId = 0
  const installed = git?.installed ? { installedCommit: git.installed } : {}
  let state: AppUpdate = { ...installed, channel, phase: native ? 'idle' : 'disabled' }
  let candidate: Package | null = null
  let build: AbortController | undefined
  let local: LocalZip | undefined
  let feed: Awaited<ReturnType<typeof openFeed>> | undefined
  let feedId = 0
  const publish = (next: Omit<AppUpdate, 'channel'>) => { state = { ...installed, ...next, channel }; send(state) }
  const close = () => {
    feedId++
    build?.abort()
    build = undefined
    feed?.close()
    feed = undefined
    void local?.dispose()
    local = undefined
  }
  const failed = (error?: unknown) => {
    close()
    if (state.phase === 'downloading' || state.phase === 'restarting') {
      const message = error instanceof Error ? error.message : ''
      const issue = error instanceof GitUpdateError ? error.message
        : /digest|sha-?256|downloaded file (?:size|is \d+ bytes, expected)/i.test(message)
        ? '받은 파일이 예상 크기 또는 SHA-256과 일치하지 않아 설치를 중단했습니다.'
        : /signature|code sign/i.test(message)
          ? '새 앱의 서명을 확인하지 못해 설치를 중단했습니다. 배포 인증서를 확인하세요.'
          : channel === 'git' ? 'Git 업데이트에 실패했습니다. 디스크 여유 공간과 앱 폴더 권한을 확인하세요.'
            : '업데이트에 실패했습니다. 네트워크와 앱 폴더 쓰기 권한을 확인한 뒤 다시 시도하세요.'
      publish({ ...state, phase: 'error', delta: undefined, progress: undefined, issue })
    }
  }
  native?.on('error', failed)
  native?.on('update-not-available', failed)
  native?.on('update-downloaded', () => {
    close()
    // 완료 이벤트는 패치 적용과 전체 ZIP 전환을 구분하지 않는다.
    if (state.phase === 'downloading') publish({ ...state, phase: 'ready', delta: undefined, progress: undefined })
  })
  async function check() {
    if (!native || !['idle', 'current', 'available', 'error'].includes(state.phase)) return
    const id = ++checkId
    candidate = null
    publish({ phase: 'checking', checkedAt: state.checkedAt })
    try {
      if (channel === 'git') {
        if (!git) throw new GitUpdateError('Git 업데이트를 사용할 수 없습니다.')
        const commit = await git.check()
        if (id !== checkId) return
        publish(commit ? { phase: 'available', commit, checkedAt: Date.now() } : { phase: 'current', checkedAt: Date.now() })
        return
      }
      const next = await latest(channel)
      if (id !== checkId) return
      candidate = next
      if (!candidate) { publish({ phase: 'current', checkedAt: Date.now() }); return }
      const { version, size, delta } = candidate
      const available: Omit<AppUpdate, 'channel'> = { phase: 'available', version, size, checkedAt: Date.now() }
      if (delta) available.delta = { size: delta.size, savingsPercent: (size - delta.size) / size * 100 }
      publish(available)
    } catch (error) {
      if (id !== checkId) return
      publish({ phase: 'error', checkedAt: state.checkedAt, issue: error instanceof Error ? error.message : '업데이트 확인에 실패했습니다.' })
    }
  }
  async function setChannel(value: unknown) {
    if (!isUpdateChannel(value)) throw Error('잘못된 업데이트 채널입니다.')
    if (value === channel) return
    if (!native || !canSwitchUpdateChannel(state.phase)) throw Error('업데이트를 적용한 후에 채널을 변경할 수 있습니다.')
    // 저장 실패 시 기존 채널과 후보를 유지한다. 이전 조회 결과는 새 채널을 덮어쓸 수 없다.
    channels.save(value)
    channel = value
    candidate = null
    publish({ phase: 'idle' })
    await check()
  }
  async function download() {
    if (!native || state.phase !== 'available' || (!candidate && !state.commit)) return
    const id = feedId
    const selected = state
    publish({ ...selected, phase: 'downloading' })
    try {
      let pkg: Package | LocalZip | null = candidate
      if (selected.commit && git) {
        build = new AbortController()
        const zip = await git.prepare(selected.commit, progress => {
          if (id === feedId) publish({ ...state, progress })
        }, build.signal)
        if (id !== feedId) { await zip?.dispose(); return }
        build = undefined
        if (!zip) { publish(selected); return }
        local = pkg = zip
        publish({ ...state, version: zip.version, progress: '설치할 앱의 서명을 확인하고 있습니다…' })
      }
      if (!pkg) throw Error('업데이트 대상이 없습니다.')
      const opened = await openFeed(pkg)
      // 루프백을 여는 동안 종료되거나 네이티브 오류를 받은 시도는 폐기한다.
      if (id !== feedId) { opened.close(); return }
      feed = opened
      native.setFeedURL({ url: feed.url })
      // setFeedURL 중 동기 오류가 발생하면 failed가 이미 피드를 닫았다.
      if (id === feedId) native.checkForUpdates()
    } catch (error) { if (id === feedId) failed(error) }
  }
  async function apply() {
    if (state.phase !== 'ready') return
    publish({ ...state, phase: 'restarting', issue: undefined })
    try {
      const issue = await restart()
      if (issue !== undefined) publish({ ...state, phase: 'ready', issue })
    } catch (error) { failed(error) }
  }
  return { snapshot: () => state, check, setChannel, download, apply, building: () => !!build, close() { checkId++; close() } }
}
