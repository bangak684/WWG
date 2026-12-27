import { createHash } from 'node:crypto'
import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import asar from '@electron/asar'

// ZIP 파일과 app.asar 양쪽에서 개발 환경의 파일이 배포본에 섞이는 것을 막는다.
const localNames = new Set([
  '.ds_store', '__macosx', '.git', '.git-credentials', '.npmrc', '.netrc', '.ssh', '.aws', '.codex', '.claude', '.dsh',
  'local-signing.sha1', 'auth.json', 'provider-secrets.json', 'providers.json', 'usage-accounts.json',
  'agent-sessions.json', 'auto-approvals.jsonl', 'diagnostics.json', 'workspaces.json', 'schedules.json', 'usage.json',
])
const localFile = /^(?:\._.*|\.env(?:\..*)?|\.?credentials\.(?:json|ya?ml)|id_(?:rsa|dsa|ecdsa|ed25519)|.*\.(?:p8|p12|pfx|pem|key|keychain(?:-db)?|jks|keystore|draft|wwg))$/i

export function safePath(name) {
  return typeof name === 'string' && !/[\\:\x00-\x1f\x7f]/.test(name) &&
    name.split('/').every(part => part && part !== '.' && part !== '..' &&
      !localNames.has(part.toLowerCase()) && !localFile.test(part))
}

export function checkManifests(manifest, lock, version) {
  const root = lock?.packages?.['']
  if (![manifest, lock, root].every(item => item?.name === 'wwg' && item.version === version) ||
      !['dependencies', 'devDependencies'].every(key => isDeepStrictEqual(manifest[key], root[key]))) {
    throw Error('package.json과 package-lock.json의 앱 이름, 버전 또는 의존성이 다릅니다.')
  }
}

function allowedEntry(name) {
  if (!safePath(name)) return false
  if (name === 'package.json' || name === 'out') return true
  const [root, folder] = name.split('/')
  if (root === 'node_modules') return true
  return root === 'out' && ['main', 'preload', 'renderer'].includes(folder) && !name.endsWith('.map')
}

function checkDigest(data, integrity, name) {
  if (integrity?.algorithm !== 'SHA256' || createHash('sha256').update(data).digest('hex') !== integrity.hash) {
    throw Error('ASAR SHA-256이 다릅니다. ' + name)
  }
}

function externalFiles(root) {
  const files = new Map()
  const dir = lstatSync(root, { throwIfNoEntry: false })
  if (!dir) return files
  if (!dir.isDirectory()) throw Error('ASAR 외부 폴더가 올바르지 않습니다.')
  function visit(folder) {
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
      const name = join(folder, entry.name)
      if (entry.isDirectory()) visit(name)
      else if (entry.isFile()) files.set(name, lstatSync(join(root, name)).size)
      else throw Error('ASAR 외부 파일이 올바르지 않습니다. ' + name)
    }
  }
  visit('')
  return files
}

// 패키지 코드를 실행하지 않고 Electron이 열 파일을 검사한다.
export function checkAsar(archive, version, integrity) {
  function required(name, max = Number.MAX_SAFE_INTEGER) {
    const entry = asar.statFile(archive, name, false)
    if (!Number.isSafeInteger(entry?.size) || entry.size <= 0 || entry.size > max || entry.unpacked || entry.link) {
      throw Error('ASAR 내부 파일이 없거나 올바르지 않습니다. ' + name)
    }
  }
  function text(name) {
    required(name, 1024 * 1024)
    return asar.extractFile(archive, name, false).toString('utf8')
  }
  try {
    const stat = lstatSync(archive)
    if (!stat.isFile()) throw Error('일반 ASAR 파일이 필요합니다.')
    const { headerString, headerSize } = asar.getRawHeader(archive)
    checkDigest(headerString, integrity, '헤더')
    // 앞의 8바이트는 헤더 길이 레코드다. 본문 오프셋은 헤더 끝을 기준으로 한다.
    const dataSize = stat.size - 8 - headerSize
    const ranges = []
    const external = externalFiles(archive + '.unpacked')
    for (const path of asar.listPackage(archive)) {
      const name = path.slice(1)
      if (!allowedEntry(name)) {
        throw Error('ASAR에 배포 대상이 아닌 파일이 있습니다. ' + name)
      }
      const entry = asar.statFile(archive, name, false)
      if (entry.files) continue
      if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.link) {
        throw Error('잘못된 ASAR 항목입니다. ' + name)
      }
      if (entry.unpacked) {
        const size = external.get(name)
        if (!external.delete(name)) throw Error('ASAR 외부 파일이 없습니다. ' + name)
        // 네이티브 파일의 크기와 내용은 ASAR 생성 후 코드 서명 단계에서 바뀐다.
        if (size && /\.(node|dylib)$/.test(name)) continue
        if (size !== entry.size) throw Error('ASAR 외부 파일 크기가 다릅니다. ' + name)
      } else {
        const offset = Number(entry.offset)
        if (!Number.isSafeInteger(offset) || offset < 0 || String(offset) !== entry.offset || offset > dataSize - entry.size) {
          throw Error('ASAR 본문 범위를 벗어났습니다. ' + name)
        }
        if (entry.size) ranges.push({ offset, size: entry.size })
      }
      checkDigest(asar.extractFile(archive, name, false), entry.integrity, name)
    }
    if (external.size) throw Error('ASAR 목록에 없는 외부 파일이 있습니다. ' + external.keys().next().value)
    let end = 0
    for (const { offset, size } of ranges.sort((a, b) => a.offset - b.offset)) {
      if (offset !== end) throw Error('ASAR 본문 범위가 겹치거나 비어 있습니다.')
      end += size
    }
    if (end !== dataSize) throw Error('ASAR 본문 크기가 다릅니다.')
    const pkg = JSON.parse(text('package.json'))
    if (pkg.name !== 'wwg' || pkg.productName !== 'WWG' || pkg.version !== version || pkg.main !== 'out/main/index.js') {
      throw Error('ASAR 앱 이름, 버전 또는 실행 경로가 다릅니다. 예상 버전 ' + version)
    }
    required(pkg.main)
    required('out/preload/index.cjs')
    const html = text('out/renderer/index.html')
    const assets = [...html.matchAll(/\b(?:src|href)=["']\.\/(assets\/[^"']+)["']/g)]
    if (!assets.some(([, file]) => file.endsWith('.js'))) throw Error('렌더러 시작 스크립트가 없습니다.')
    for (const [, file] of assets) required('out/renderer/' + file)
    return pkg.wwgReleaseCommit
  } finally {
    asar.uncache(archive)
  }
}
