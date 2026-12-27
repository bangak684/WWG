import { execFileSync } from 'node:child_process'
import { compareVersions, testFor, updateVersion } from '../../src/shared/update-version.ts'
import { parsedVersion, releaseRevision, zipName } from './files.mjs'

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

// 전환을 위해 로컬에만 둔 테스트판도 허용한다. 공개했다면 실제 배포 ZIP과 같아야 한다.
function checkExtra(releases, version, zip) {
  if (!version) return
  if (zip?.name !== zipName(version)) throw Error('추가 패치의 출발 ZIP을 확인하지 못했습니다.')
  const matches = releases.filter(item => item.tag_name === 'v' + version)
  if (!matches.length) return
  if (matches.length !== 1) throw Error('추가 패치의 출발 릴리스를 식별할 수 없습니다.')
  checkPrevious(matches[0], version, zip)
  return matches[0].id
}

// Remote mutations are separate commands. The release ID ties each change to the checked object.
export function remote(config, artifacts, gh = run, revision = releaseRevision) {
  const { action, from, to, confirm, patchFrom, published: verifyPublished } = config
  const { files, previous, extra, commit } = artifacts
  const api = (path, ...args) => {
    const result = gh(['api', '--hostname', 'github.com', endpoint + path, ...args])
    return result && JSON.parse(result)
  }
  const target = parsedVersion(to)
  const testing = target.test
  const head = ref => gh(['api', '--hostname', 'github.com', 'repos/' + repo + '/commits/refs/' + ref, '--jq', '.sha']).trim()
  const checkTag = () => {
    if (!/^[a-f0-9]{40}$/.test(commit) || head('tags/v' + to) !== commit) {
      throw Error('서명된 ZIP과 원격 태그의 커밋이 다릅니다.')
    }
  }
  // 이름이 같은 다른 빌드를 막고, 업로드 도중 브랜치나 태그가 바뀌면 초안에서 멈춘다.
  const checkCommit = () => {
    checkTag()
    if (revision() !== commit || (!testing && head('heads/stable') !== commit)) {
      throw Error('서명된 ZIP과 로컬 소스 또는 정규판 stable 커밋이 다릅니다.')
    }
  }
  // 채널 선택은 앱의 최근 100건 규칙을 따르되 중복 방지에는 오래된 초안까지 확인한다.
  const allReleases = () => {
    const pages = api('?per_page=100', '--paginate', '--slurp')
    if (!Array.isArray(pages) || !pages.length || !pages.every(Array.isArray)) throw Error('GitHub 릴리스 목록을 확인하지 못했습니다.')
    return pages.flat()
  }
  // 새 정규판의 첫 테스트는 정규판을 기준으로 한다. 지난 계열의 테스트는 제외한다.
  const latest = () => {
    const stable = api('/latest')
    if (!testing) return stable
    const base = updateVersion(stable.tag_name?.slice(1))
    if (!base || !testFor(base, target)) throw Error('최신 정규판의 마지막 번호를 올린 테스트판만 게시할 수 있습니다.')
    checkRelease(stable, base.value)
    let best = stable, highest = base
    for (const release of api('?per_page=100')) {
      if (release.draft || !release.prerelease || !release.tag_name?.startsWith('v')) continue
      const version = updateVersion(release.tag_name.slice(1))
      if (version && testFor(base, version) && compareVersions(version, highest) > 0) {
        best = release
        highest = version
      }
    }
    return best
  }
  if (action === 'verify' && verifyPublished) {
    const release = api('/tags/v' + to)
    checkAssets(release, to, files)
    const current = latest()
    checkAssets(current, to, files)
    if (current.id !== release.id) throw Error('최신 릴리스와 태그의 릴리스가 다릅니다.')
    // 과거 배포본에는 커밋 표시가 없다. 게시 후 stable은 다음 작업으로 이동할 수 있다.
    if (commit !== undefined) checkTag()
    return
  }
  const source = parsedVersion(from)
  if (compareVersions(target, source) <= 0) throw Error('버전을 낮출 수 없습니다.')
  if (action === 'publish' && confirm === 'v' + to) {
    if (!testing && source.test) throw Error('정규판은 이전 정규판을 기준으로 게시하세요.')
    const old = latest()
    checkPrevious(old, from, previous)
    const sameVersion = item => item.tag_name === confirm || (!testing && item.tag_name === to)
    const before = allReleases()
    if (before.some(sameVersion)) throw Error('이미 같은 버전의 초안 또는 릴리스가 있습니다. ' + confirm)
    const extraId = checkExtra(before, patchFrom, extra)
    checkCommit()
    gh(['release', 'create', 'v' + to, '--repo', 'github.com/' + repo, '--draft', '--verify-tag',
      ...(testing ? ['--prerelease', '--latest=false'] : []),
      '--title', 'WWG ' + to, config.tagNotes ? '--notes-from-tag' : '--generate-notes', ...files.map(file => file.path)])
    const after = allReleases()
    if (checkExtra(after, patchFrom, extra) !== extraId) throw Error('업로드 중 추가 패치의 출발 릴리스가 바뀌었습니다.')
    const drafts = after.filter(sameVersion)
    if (drafts.length !== 1) throw Error('업로드한 초안을 식별할 수 없습니다.')
    const [draft] = drafts
    checkAssets(draft, to, files, true)
    const current = latest()
    checkPrevious(current, from, previous)
    if (current.id !== old.id) throw Error('업로드 중 최신 릴리스가 바뀌었습니다.')
    checkCommit()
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
