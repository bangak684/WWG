import { execFileSync } from 'node:child_process'
import { compareVersions, updateVersion } from '../../src/shared/update-version.ts'
import { parsedVersion, zipName } from './files.mjs'

const repo = 'bangak684/WWG'
const endpoint = 'repos/' + repo + '/releases'
const run = args => execFileSync('gh', args, {
  encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: '1' },
})

function checkRelease(release, version, draft = false) {
  if (!Number.isSafeInteger(release?.id) || release.id <= 0 || release.tag_name !== 'v' + version ||
    release.draft !== draft || release.prerelease !== parsedVersion(version).test || !Array.isArray(release.assets)) {
    throw Error('GitHub 릴리스 버전 또는 공개 상태가 다릅니다. v' + version)
  }
}

// GitHub assigns the public download URL on publication. A draft may use an untagged URL.
// https://docs.github.com/en/rest/releases/assets
function checkAsset(release, name, expected) {
  const matches = release.assets.filter(asset => asset.name === name)
  const [asset] = matches
  const url = `https://github.com/${repo}/releases/download/${release.tag_name}/${name}`
  if (matches.length !== 1 || asset.state !== 'uploaded' || !Number.isSafeInteger(asset.size) || asset.size <= 0 ||
      !/^sha256:[0-9a-f]{64}$/.test(asset.digest) || (!release.draft && asset.browser_download_url !== url) ||
      (expected && (asset.size !== expected.size || asset.digest !== 'sha256:' + expected.sha256))) {
    throw Error('GitHub 파일의 상태, 경로, 크기 또는 SHA-256이 다릅니다. ' + name)
  }
}

export function checkAssets(release, version, files, draft = false) {
  checkRelease(release, version, draft)
  if (release.assets.length !== files.length) throw Error('GitHub 첨부 파일 수가 다릅니다.')
  for (const file of files) checkAsset(release, file.name, file)
}

function checkPrevious(release, from, previous) {
  checkRelease(release, from)
  checkAsset(release, zipName(from), previous)
}

// Remote mutations are separate commands. The release ID ties each change to the checked object.
export function remote({ action, from, to, confirm }, { files, previous }, gh = run) {
  const api = (path, ...args) => {
    const result = gh(['api', '--hostname', 'github.com', endpoint + path, ...args])
    return result && JSON.parse(result)
  }
  const target = parsedVersion(to), source = parsedVersion(from)
  const testing = target.test
  if (testing === source.test && compareVersions(target, source) <= 0) throw Error('버전을 낮출 수 없습니다.')
  // 테스트 번호는 정규 번호와 독립적이다. 첫 테스트판을 게시할 때만 정규판을 기준으로 확인한다.
  const latest = () => {
    const stable = api('/latest')
    if (!testing) return stable
    const base = updateVersion(stable.tag_name?.slice(1))
    if (!base || base.test || base.major > 0) throw Error('최신 정규 릴리스를 확인할 수 없습니다.')
    checkRelease(stable, base.value)
    let best = stable, highest = base
    for (const release of api('?per_page=100')) {
      if (release.draft || !release.prerelease || !release.tag_name?.startsWith('v')) continue
      const version = updateVersion(release.tag_name.slice(1))
      if (version?.test && (!highest.test || compareVersions(version, highest) > 0)) {
        best = release
        highest = version
      }
    }
    return best
  }
  if (action === 'publish' && confirm === 'v' + to) {
    if (!testing && source.test) throw Error('정규판은 이전 정규판을 기준으로 게시하세요.')
    const old = latest()
    checkPrevious(old, from, previous)
    gh(['release', 'create', 'v' + to, '--repo', 'github.com/' + repo, '--draft', '--verify-tag',
      ...(testing ? ['--prerelease', '--latest=false'] : []),
      '--title', 'WWG ' + to, '--generate-notes', ...files.map(file => file.path)])
    const drafts = api('?per_page=100').filter(item => item.tag_name === 'v' + to)
    if (drafts.length !== 1) throw Error('업로드한 초안을 식별할 수 없습니다.')
    const [draft] = drafts
    checkAssets(draft, to, files, true)
    const current = latest()
    checkPrevious(current, from, previous)
    if (current.id !== old.id) throw Error('업로드 중 최신 릴리스가 바뀌었습니다.')
    api('/' + draft.id, '--method', 'PATCH', '-F', 'draft=false',
      '-F', 'prerelease=' + testing, '-f', 'make_latest=' + !testing)
    const published = latest()
    checkAssets(published, to, files)
    if (published.id !== draft.id) throw Error('새 릴리스가 최신으로 지정되지 않았습니다.')
    return
  }
  if (action === 'cleanup' && confirm === 'v' + from) {
    if (testing !== source.test) throw Error('다른 채널의 릴리스를 삭제할 수 없습니다.')
    const old = api('/tags/v' + from)
    checkPrevious(old, from, previous)
    const published = latest()
    checkAssets(published, to, files)
    if (old.id === published.id) throw Error('최신 릴리스는 삭제할 수 없습니다.')
    api('/' + old.id, '--method', 'DELETE')
    return
  }
  throw Error('작업 대상 태그를 --confirm 옵션으로 명시하세요.')
}
