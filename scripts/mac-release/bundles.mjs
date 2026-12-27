import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs'
import { isAbsolute, join, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import signing from '../sign-local.cjs'
import { describe, loadPair, project, releaseRevision, requireNew, save, sha256, zipName } from './files.mjs'
import { checkAsar, checkManifests, safePath } from './payload.mjs'

function read(command, ...args) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: 'pipe', maxBuffer: 8 * 1024 * 1024 }).trim()
}

// Use the same archiver as SQRLZipArchiver, with no caller-supplied ditto flags.
function ditto(...args) {
  execFileSync('/usr/bin/ditto', args, { env: { DITTOABORT: '1' }, stdio: 'inherit' })
}

export function checkArchive(names, listing) {
  const paths = names.split('\n'), rows = listing.split('\n')
  if (paths.length !== rows.length) throw Error('ZIP 경로와 권한 목록의 개수가 다릅니다.')
  const entries = new Map()
  for (const [index, name] of paths.entries()) {
    const path = name.replace(/\/$/, '')
    if (!name.startsWith('WWG.app/') || !safePath(path)) throw Error('잘못된 ZIP 경로입니다. ' + name)
    const row = rows[index], type = row[0]
    const [entry, link, extra] = row.split(' -> ')
    if (!entry.endsWith(' ' + name) || (type === 'd') !== name.endsWith('/') ||
        !/^[-dl][r-][w-][x-][r-][w-][x-][r-][w-][x-]\s/.test(row) || extra !== undefined) {
      throw Error('ZIP의 파일 형식 또는 권한을 확인할 수 없습니다. ' + name)
    }
    if (type === 'l' ? !safePath(link) : link !== undefined || row[5] === 'w' || row[8] === 'w') {
      throw Error('ZIP에 허용되지 않은 링크 또는 쓰기 권한이 있습니다. ' + name)
    }
    const key = path.normalize('NFC').toLowerCase()
    if (entries.has(key)) throw Error('ZIP에 중복된 경로가 있습니다. ' + name)
    entries.set(key, type)
  }
  // 링크나 파일보다 먼저 기록된 하위 항목도 압축 해제 전에 검사한다.
  for (const path of entries.keys()) {
    for (let end = path.indexOf('/'); end !== -1; end = path.indexOf('/', end + 1)) {
      const type = entries.get(path.slice(0, end))
      if (type && type !== 'd') throw Error('ZIP의 상위 경로가 폴더가 아닙니다. ' + path)
    }
  }
}

export function inspectTree(root) {
  if (!lstatSync(root).isDirectory()) throw Error('앱 번들 폴더가 필요합니다.')
  const prefix = realpathSync(root) + sep
  const entries = new Map()
  function visit(name) {
    const path = join(root, name)
    const stat = lstatSync(path)
    const mode = stat.mode & 0o7777
    if (stat.isSymbolicLink()) {
      const link = readlinkSync(path)
      if (isAbsolute(link) || !realpathSync(path).startsWith(prefix)) throw Error('번들 외부로 연결됩니다. ' + name)
      entries.set(name, { mode, link })
      return
    }
    if (mode & 0o7022) throw Error('ShipIt과 호환되지 않는 파일 권한입니다. ' + name)
    if (stat.isDirectory()) {
      entries.set(name, { mode, directory: true })
      for (const child of readdirSync(path)) visit(join(name, child))
    } else if (stat.isFile()) {
      entries.set(name, { mode, sha256: sha256(path) })
    } else throw Error('지원하지 않는 번들 파일입니다. ' + name)
  }
  visit('.')
  return entries
}

export function compareTree(expected, actual) {
  if (expected.size !== actual.size) throw Error('복원된 앱의 파일 수가 다릅니다.')
  for (const [name, entry] of expected) {
    if (!isDeepStrictEqual(entry, actual.get(name))) throw Error('복원된 내용, 링크 또는 권한이 다릅니다. ' + name)
  }
}

export function checkIdentity(info, version, arch) {
  if (info.CFBundleIdentifier !== 'app.wwg.desktop' || info.CFBundleExecutable !== 'WWG' ||
      info.CFBundleVersion !== version || info.CFBundleShortVersionString !== version || arch !== 'arm64') {
    throw Error('WWG 앱 ID, 실행 파일, 버전 또는 arm64 아키텍처가 다릅니다. 예상 버전 ' + version)
  }
}

export function inspectBundle(app, version, pin) {
  const tree = inspectTree(app)
  const info = JSON.parse(read('/usr/bin/plutil', '-convert', 'json', '-o', '-', join(app, 'Contents/Info.plist')))
  checkIdentity(info, version, read('/usr/bin/lipo', '-archs', join(app, 'Contents/MacOS/WWG')))
  signing.verifySignature(app, pin)
  const commit = checkAsar(join(app, 'Contents/Resources/app.asar'), version, info.ElectronAsarIntegrity?.['Resources/app.asar'])
  const requirement = read('/usr/bin/codesign', '-d', '-r-', app)
  if (!requirement.startsWith('designated => ')) throw Error('유효한 앱 서명 요구사항이 없습니다.')
  const entitlements = new Map()
  for (const [name, entry] of tree) {
    if (entry.sha256 && name.startsWith('Contents/Resources/app.asar.unpacked/') && /\.(node|dylib)$/.test(name)) {
      read('/usr/bin/codesign', '--verify', '--strict', join(app, name))
    }
    if (entry.directory && (name === '.' || /\.(app|xpc|appex)$/.test(name))) {
      entitlements.set(name, read('/usr/bin/codesign', '-d', '--entitlements', '-', '--xml', join(app, name)))
    }
  }
  return { app, tree, requirement, entitlements, commit }
}

export function checkCompatibility(before, after) {
  if (before.requirement !== after.requirement || !isDeepStrictEqual(before.entitlements, after.entitlements)) {
    throw Error('기존 앱과 지정 서명 요구사항 또는 앱·도우미 권한이 다릅니다.')
  }
  for (const [name, entry] of before.tree) {
    const next = after.tree.get(name)
    if (next && entry.mode !== next.mode) throw Error('버전 사이에서 파일 권한이 달라졌습니다. ' + name)
  }
}

function unpack(work, zip, version, pin) {
  const dest = join(work, 'unpack-' + version)
  mkdirSync(dest)
  checkArchive(read('/usr/bin/tar', '-tf', zip.path), read('/usr/bin/tar', '-tvf', zip.path))
  ditto('-xk', zip.path, dest)
  if (!isDeepStrictEqual(readdirSync(dest), ['WWG.app'])) throw Error('ZIP 최상위에는 WWG.app 하나만 있어야 합니다.')
  return inspectBundle(join(dest, 'WWG.app'), version, pin)
}

export function loadBundle(work, version, pin) {
  const files = loadPair(work, zipName(version))
  return { files, bundle: unpack(work, files[0], version, pin) }
}

export function buildZip(work, version, pin) {
  const name = zipName(version)
  const json = file => JSON.parse(readFileSync(join(project, file), 'utf8'))
  checkManifests(json('package.json'), json('package-lock.json'), version)
  requireNew(name)
  const output = join(work, 'build')
  const commit = releaseRevision()
  if (!commit) console.warn('공개용 커밋을 확인할 수 없어 로컬 설치용 ZIP만 만듭니다.')
  const metadata = commit ? ['--config.extraMetadata.wwgReleaseCommit=' + commit] : []
  execFileSync('npm', ['run', 'package', '--', '--config.directories.output=' + output, '--config.buildVersion=' + version, ...metadata],
    { cwd: project, stdio: 'inherit' })
  const built = inspectBundle(join(output, 'mac-arm64/WWG.app'), version, pin)
  const path = join(work, name)
  // Keep signatures embedded in Mach-O and CodeResources. AppleDouble sidecars
  // can become stray files after extraction and retain an old app.asar signature.
  ditto('-ck', '--norsrc', '--noextattr', '--keepParent', built.app, path)
  const zip = describe(path)
  const packed = unpack(work, zip, version, pin)
  compareTree(built.tree, packed.tree)
  if (packed.commit !== commit || (commit && releaseRevision() !== commit)) throw Error('빌드 도중 소스 또는 앱의 커밋이 달라졌습니다.')
  save(zip)
  return zip
}
