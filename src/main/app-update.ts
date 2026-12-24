import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { AppUpdate } from '../shared/app-update'

const repository = 'bangak684/WWG'
const versionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/
const releaseSchema = z.object({
  tag_name: z.string(), draft: z.literal(false), prerelease: z.literal(false),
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

export function newerPackage(current: string, data: unknown): Package | null {
  const release = releaseSchema.safeParse(data)
  if (!release.success) throw Error('GitHub 정식 릴리스 정보를 확인할 수 없습니다.')
  const { tag_name: tag, assets } = release.data
  const version = tag.replace(/^v/, '')
  if (!versionPattern.test(version) || !versionPattern.test(current)) throw Error('WWG 버전 형식을 확인해 주세요.')
  const installed = current.split('.').map(Number)
  const diff = version.split('.').map((n, i) => Number(n) - installed[i]).find(n => n !== 0)
  if (!diff || diff < 0) return null
  const zip = releaseFile(assets, tag, 'WWG-' + version + '-mac-arm64.zip')
  if (!zip) throw Error('새 버전의 Apple Silicon용 ZIP 또는 SHA-256이 아직 준비되지 않았습니다.')
  const pkg: Package = { version, ...zip }
  // scripts/mac-release/files.mjs의 deltaName과 같은 단일 버전 증가만 허용한다.
  const [major, minor, patchNumber] = installed
  const next = [`${major}.${minor}.${patchNumber + 1}`, `${major}.${minor + 1}.0`, `${major + 1}.0.0`]
  if (tag === 'v' + version && next.includes(version)) {
    const patch = releaseFile(assets, tag, 'WWG-' + current + '-to-' + version + '-mac-arm64.delta')
    if (patch && patch.size < zip.size) pkg.delta = { from_version: current, ...patch }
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

export async function latestPackage(current: string, request = fetch, readVersion = runningBundleVersion) {
  const response = await request('https://api.github.com/repos/' + repository + '/releases/latest', {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'WWG/' + current },
    redirect: 'error', signal: AbortSignal.timeout(15_000),
  }).catch(() => { throw Error('GitHub에 연결할 수 없습니다. 네트워크를 확인하고 다시 시도하세요.') })
  if (!response.ok) {
    if (response.status === 403 || response.status === 429) throw Error('GitHub 요청이 제한되었습니다. 잠시 후 다시 확인하세요.')
    throw Error('GitHub에서 릴리스를 확인하지 못했습니다. (HTTP ' + response.status + ')')
  }
  const pkg = newerPackage(current, await response.json().catch(() => null))
  if (pkg?.delta && await readVersion().catch(() => undefined) !== pkg.delta.from_version) delete pkg.delta
  return pkg
}

// Squirrel.Mac은 업데이트 피드 URL을 받는다. 확인한 항목 하나만 임시 루프백에서 제공한다.
// 패치 검증·적용에 실패하면 Squirrel이 같은 요청에서 ZIP으로 전환하고 앱 서명을 검사한다.
// https://github.com/electron/electron/blob/v45.7.0/docs/api/auto-updater.md#macos
async function openFeed(pkg: Package) {
  const path = '/' + randomBytes(24).toString('hex')
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== path) { res.writeHead(404).end(); return }
    const { url, sha256, size, version, delta } = pkg
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' })
    res.end(JSON.stringify({ url, name: version, sha256, size, delta }))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') { server.close(); throw Error('업데이트를 준비하지 못했습니다.') }
  return { url: 'http://127.0.0.1:' + address.port + path, close() { server.close(); server.closeAllConnections() } }
}

type Dependencies = {
  native: Pick<Electron.AutoUpdater, 'on' | 'setFeedURL' | 'checkForUpdates'> | null
  latest: () => Promise<Package | null>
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

export function appUpdates({ native, latest, send, restart }: Dependencies) {
  let state: AppUpdate = { phase: native ? 'idle' : 'disabled' }
  let candidate: Package | null = null
  let feed: Awaited<ReturnType<typeof openFeed>> | undefined
  let feedId = 0
  const publish = (next: AppUpdate) => { state = next; send(next) }
  const close = () => { feedId++; feed?.close(); feed = undefined }
  const failed = (error?: unknown) => {
    close()
    if (state.phase === 'downloading' || state.phase === 'restarting') {
      const message = error instanceof Error ? error.message : ''
      const issue = /digest|sha-?256|downloaded file (?:size|is \d+ bytes, expected)/i.test(message)
        ? '받은 파일이 GitHub의 크기 또는 SHA-256과 일치하지 않아 설치를 중단했습니다.'
        : /signature|code sign/i.test(message)
          ? '새 앱의 서명을 확인하지 못해 설치를 중단했습니다. 배포 인증서를 확인하세요.'
          : '업데이트에 실패했습니다. 네트워크와 앱 폴더 쓰기 권한을 확인한 뒤 다시 시도하세요.'
      publish({ ...state, phase: 'error', delta: undefined, issue })
    }
  }
  native?.on('error', failed)
  native?.on('update-not-available', failed)
  native?.on('update-downloaded', () => {
    close()
    // 완료 이벤트는 패치 적용과 전체 ZIP 전환을 구분하지 않는다.
    if (state.phase === 'downloading') publish({ ...state, phase: 'ready', delta: undefined })
  })
  async function check() {
    if (!native || !['idle', 'current', 'available', 'error'].includes(state.phase)) return
    publish({ phase: 'checking', checkedAt: state.checkedAt })
    candidate = null
    try {
      candidate = await latest()
      if (!candidate) { publish({ phase: 'current', checkedAt: Date.now() }); return }
      const { version, size, delta } = candidate
      const available: AppUpdate = { phase: 'available', version, size, checkedAt: Date.now() }
      if (delta) available.delta = { size: delta.size, savingsPercent: (size - delta.size) / size * 100 }
      publish(available)
    } catch (error) {
      publish({ phase: 'error', checkedAt: state.checkedAt, issue: error instanceof Error ? error.message : '업데이트 확인에 실패했습니다.' })
    }
  }
  async function download() {
    if (!native || state.phase !== 'available' || !candidate) return
    const id = feedId
    publish({ ...state, phase: 'downloading' })
    try {
      const opened = await openFeed(candidate)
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
  return { snapshot: () => state, check, download, apply, close }
}
