import { execFileSync } from 'node:child_process'
import { zipName } from './files.mjs'

const repo = 'bangak684/WWG'
const endpoint = 'repos/' + repo + '/releases'
const run = args => execFileSync('gh', args, {
  encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: '1' },
})

function checkRelease(release, version, draft = false) {
  if (!Number.isSafeInteger(release?.id) || release.id <= 0 || release.tag_name !== 'v' + version ||
    release.draft !== draft || release.prerelease !== false || !Array.isArray(release.assets)) {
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
  if (action === 'publish' && confirm === 'v' + to) {
    const old = api('/latest')
    checkPrevious(old, from, previous)
    gh(['release', 'create', 'v' + to, '--repo', 'github.com/' + repo, '--draft', '--verify-tag',
      '--title', 'WWG ' + to, '--generate-notes', ...files.map(file => file.path)])
    const drafts = api('?per_page=100').filter(item => item.tag_name === 'v' + to)
    if (drafts.length !== 1) throw Error('업로드한 초안을 식별할 수 없습니다.')
    const [draft] = drafts
    checkAssets(draft, to, files, true)
    const current = api('/latest')
    checkPrevious(current, from, previous)
    if (current.id !== old.id) throw Error('업로드 중 최신 릴리스가 바뀌었습니다.')
    api('/' + draft.id, '--method', 'PATCH', '-F', 'draft=false', '-f', 'make_latest=true')
    const published = api('/latest')
    checkAssets(published, to, files)
    if (published.id !== draft.id) throw Error('새 릴리스가 최신으로 지정되지 않았습니다.')
    return
  }
  if (action === 'cleanup' && confirm === 'v' + from) {
    const old = api('/tags/v' + from)
    checkPrevious(old, from, previous)
    const latest = api('/latest')
    checkAssets(latest, to, files)
    if (old.id === latest.id) throw Error('최신 릴리스는 삭제할 수 없습니다.')
    api('/' + old.id, '--method', 'DELETE')
    return
  }
  throw Error('작업 대상 태그를 --confirm 옵션으로 명시하세요.')
}
