import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { z } from 'zod'
import type { AppUpdate } from '../shared/app-update'

const repository = 'bangak684/WWG'
const versionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/
const releaseSchema = z.object({
  tag_name: z.string(), draft: z.literal(false), prerelease: z.literal(false),
  assets: z.array(z.object({ name: z.string(), state: z.string(), size: z.number(), digest: z.string().nullish() })),
})
type Package = { version: string; url: string; sha256: string; size: number }

export function newerPackage(current: string, data: unknown): Package | null {
  const release = releaseSchema.safeParse(data)
  if (!release.success) throw Error('GitHub 정식 릴리스 정보를 확인할 수 없습니다.')
  const { tag_name: tag, assets } = release.data
  const version = tag.replace(/^v/, '')
  if (!versionPattern.test(version) || !versionPattern.test(current)) throw Error('WWG 버전 형식을 확인해 주세요.')
  const installed = current.split('.').map(Number)
  const diff = version.split('.').map((n, i) => Number(n) - installed[i]).find(n => n !== 0)
  if (!diff || diff < 0) return null
  const name = 'WWG-' + version + '-mac-arm64.zip'
  const asset = assets.find(a => a.name === name && a.state === 'uploaded')
  if (!asset || !Number.isSafeInteger(asset.size) || asset.size <= 0 || !asset.digest?.match(/^sha256:[a-f0-9]{64}$/)) {
    throw Error('새 버전의 Apple Silicon용 ZIP 또는 SHA-256이 아직 준비되지 않았습니다.')
  }
  // 렌더러나 릴리스 본문에서 임의의 설치 주소를 받지 않는다.
  return { version, size: asset.size, sha256: asset.digest.slice(7),
    url: 'https://github.com/' + repository + '/releases/download/' + tag + '/' + name }
}

export async function latestPackage(current: string, request = fetch) {
  const response = await request('https://api.github.com/repos/' + repository + '/releases/latest', {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'WWG/' + current },
    redirect: 'error', signal: AbortSignal.timeout(15_000),
  }).catch(() => { throw Error('GitHub에 연결할 수 없습니다. 네트워크를 확인하고 다시 시도하세요.') })
  if (!response.ok) {
    if (response.status === 403 || response.status === 429) throw Error('GitHub 요청이 제한되었습니다. 잠시 후 다시 확인하세요.')
    throw Error('GitHub에서 릴리스를 확인하지 못했습니다. (HTTP ' + response.status + ')')
  }
  return newerPackage(current, await response.json().catch(() => null))
}

// Squirrel.Mac은 업데이트 피드 URL을 받는다. 확인한 항목 하나만 임시 루프백에서 제공한다.
// ZIP은 GitHub에서 직접 내려받고 Electron이 크기, SHA-256과 앱 서명을 검증한다.
async function openFeed(pkg: Package) {
  const path = '/' + randomBytes(24).toString('hex')
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== path) { res.writeHead(404).end(); return }
    const { url, sha256, size, version } = pkg
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' })
    res.end(JSON.stringify({ url, name: version, sha256, size }))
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
  const publish = (next: AppUpdate) => { state = next; send(next) }
  const close = () => { feed?.close(); feed = undefined }
  const failed = (error?: unknown) => {
    close()
    if (state.phase === 'downloading' || state.phase === 'restarting') {
      const message = error instanceof Error ? error.message : ''
      const issue = /digest|sha256|downloaded file size/i.test(message)
        ? '받은 파일이 GitHub의 크기 또는 SHA-256과 일치하지 않아 설치를 중단했습니다.'
        : /signature|code sign/i.test(message)
          ? '새 앱의 서명을 확인하지 못해 설치를 중단했습니다. 배포 인증서를 확인하세요.'
          : '업데이트에 실패했습니다. 네트워크와 앱 폴더 쓰기 권한을 확인한 뒤 다시 시도하세요.'
      publish({ ...state, phase: 'error', issue })
    }
  }
  native?.on('error', failed)
  native?.on('update-not-available', failed)
  native?.on('update-downloaded', () => {
    close()
    if (state.phase === 'downloading') publish({ ...state, phase: 'ready' })
  })
  async function check() {
    if (!native || !['idle', 'current', 'available', 'error'].includes(state.phase)) return
    publish({ phase: 'checking', checkedAt: state.checkedAt })
    candidate = null
    try {
      candidate = await latest()
      publish(candidate
        ? { phase: 'available', version: candidate.version, size: candidate.size, checkedAt: Date.now() }
        : { phase: 'current', checkedAt: Date.now() })
    } catch (error) {
      publish({ phase: 'error', checkedAt: state.checkedAt, issue: error instanceof Error ? error.message : '업데이트 확인에 실패했습니다.' })
    }
  }
  async function download() {
    if (!native || state.phase !== 'available' || !candidate) return
    publish({ ...state, phase: 'downloading' })
    try {
      feed = await openFeed(candidate)
      native.setFeedURL({ url: feed.url })
      native.checkForUpdates()
    } catch (error) { failed(error) }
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
