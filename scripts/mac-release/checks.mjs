import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import asar from '@electron/asar'
import { checkArchive, checkCompatibility, checkIdentity, compareTree, inspectTree } from './bundles.mjs'
import { options } from './cli.mjs'
import { deltaName, describe, loadPair, save, temporary, zipName } from './files.mjs'
import { remote } from './github.mjs'
import * as payload from './payload.mjs'
import { patchSources } from './prepare.mjs'
import permissions from './permissions.cjs'
import { binaryDelta, checkFormat, checkSize } from './sparkle.mjs'

const from = '0.9.0'
const to = '0.10.0'
const patch = 'WWG-0.9.0-to-0.10.0-mac-arm64.delta'
const commit = 'bc'.repeat(20)

test('심볼릭 링크로 배포 도구를 실행해도 도움말과 잘못된 인수의 종료 상태가 유지된다', () => temporary(work => {
  const alias = join(work, 'WWG 배포 확인.mjs')
  symlinkSync(join(import.meta.dirname, 'cli.mjs'), alias)
  const invoke = (...args) => spawnSync(process.execPath, [alias, ...args], { cwd: work, encoding: 'utf8' })
  const help = invoke('--help')
  assert.equal(help.status, 0, help.stderr)
  assert.match(help.stdout, /npm run release:verify/)
  const invalid = invoke('verify', '--to', 'invalid')
  assert.equal(invalid.status, 1)
  assert.match(invalid.stderr, /배포 작업 중단/)
}))

test('하네스 자격 증명과 WWG 사용자 데이터가 ZIP과 ASAR에 들어갈 수 없다', () => {
  for (const file of [
    '.dsh/.credentials.yaml', '.codex/config.toml', '.claude/settings.json', '.aws/credentials', '.netrc',
    '.git-credentials', 'id_ed25519', 'signing.p8', 'LOCAL-SIGNING.sha1', 'Provider-Secrets.json',
    'agent-sessions.json', 'auto-approvals.jsonl', 'usage-accounts.json', 'workspaces.json', 'schedules.json',
    'records/drafts/entry.draft', 'records/turn-history/entry.wwg',
  ]) {
    for (const root of ['WWG.app/Contents/Resources/', 'node_modules/pkg/']) {
      assert.equal(payload.safePath(root + file), false, file)
    }
  }
  for (const file of ['@scope/credentials/index.js', 'out/renderer/assets/usage.js', 'app.asar.unpacked']) {
    assert.equal(payload.safePath(file), true)
  }
})

test('빌드 전에 앱과 잠금 파일의 두 버전 및 직접 의존성을 모두 대조한다', () => {
  const manifest = { name: 'wwg', version: to, dependencies: { lib: '1' }, devDependencies: { tool: '2' } }
  const lock = { name: 'wwg', version: to, packages: { '': manifest } }
  payload.checkManifests(manifest, lock, to)
  assert.throws(() => payload.checkManifests(manifest, lock, from))
  assert.throws(() => payload.checkManifests(manifest, { ...lock, version: from }, to))
  for (const change of [{ name: 'other' }, { version: from }, { dependencies: {} }, { devDependencies: {} }]) {
    assert.throws(() => payload.checkManifests(manifest, { ...lock, packages: { '': { ...manifest, ...change } } }, to))
  }
})

function asarFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'wwg-asar-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const app = join(dir, 'source'), archive = join(dir, 'app.asar')
  const manifest = { name: 'wwg', productName: 'WWG', main: 'out/main/index.js', version: to, wwgReleaseCommit: commit }
  const verify = (version = to) => payload.checkAsar(archive, version, {
    algorithm: 'SHA256', hash: createHash('sha256').update(asar.getRawHeader(archive).headerString).digest('hex'),
  })
  function write(name, data) {
    const path = join(app, name)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, data)
  }
  write('package.json', JSON.stringify(manifest))
  write(manifest.main, 'main')
  write('out/renderer/index.html', '<script src="./assets/main.js"></script>')
  write('out/renderer/assets/main.js', 'renderer')
  return { app, archive, write, verify }
}

test('실제 ASAR에서 앱 버전, 필수 진입점과 로컬 파일 혼입을 확인한다', async t => {
  const { app, archive, write, verify } = asarFixture(t)
  await asar.createPackage(app, archive)
  assert.throws(verify, /preload/)
  write('out/preload/index.cjs', 'preload')
  await asar.createPackage(app, archive)
  assert.equal(verify(), commit)
  assert.throws(() => verify(from), /버전/)
  assert.throws(() => payload.checkAsar(archive, to, { algorithm: 'SHA256', hash: '0'.repeat(64) }), /헤더/)
  const damaged = readFileSync(archive)
  damaged[damaged.length - 1] ^= 1
  writeFileSync(archive, damaged)
  assert.throws(verify, /SHA-256/)
  for (const file of ['out/renderer/.env.local', 'out/profile.json', 'node_modules/pkg/signing.pfx', 'out/main/index.js.map']) {
    write(file, 'private-value')
    await asar.createPackage(app, archive)
    assert.throws(verify, /배포/)
    rmSync(join(app, file))
  }
  write('out/renderer/assets/main.js', '')
  await asar.createPackage(app, archive)
  assert.throws(verify, /main\.js/)
})

test('ASAR 목록에 없는 후행 데이터와 잘린 본문을 거부한다', async t => {
  const { app, archive, write, verify } = asarFixture(t)
  write('out/preload/index.cjs', 'preload')
  await asar.createPackage(app, archive)
  const bytes = readFileSync(archive)
  writeFileSync(archive, Buffer.concat([bytes, Buffer.from('extra')]))
  assert.throws(verify, /크기|범위/)
  writeFileSync(archive, bytes.subarray(0, -1))
  assert.throws(verify, /크기|범위/)
})

test('ASAR보다 큰 외부 모듈을 허용하고 누락·변경·링크·불필요한 외부 파일은 거부한다', async t => {
  const { app, archive, write, verify } = asarFixture(t)
  write('out/preload/index.cjs', 'preload')
  write('node_modules/vendor/module.node', Buffer.alloc(64 * 1024, 1))
  write('node_modules/vendor/script.js', 'valid')
  await asar.createPackageWithOptions(app, archive, { unpackDir: 'node_modules/vendor' })
  const outside = join(archive + '.unpacked', 'node_modules/vendor')
  const native = join(outside, 'module.node'), js = join(outside, 'script.js')
  assert.ok(lstatSync(native).size > lstatSync(archive).size)
  assert.equal(verify(), commit)
  // 실제 네이티브 파일은 이후 별도로 codesign 검증을 거친다.
  writeFileSync(native, 'signed')
  assert.equal(verify(), commit)
  writeFileSync(join(outside, 'extra.js'), 'extra')
  assert.throws(verify, /외부/)
  rmSync(join(outside, 'extra.js'))
  writeFileSync(js, 'other')
  assert.throws(verify, /SHA-256/)
  writeFileSync(js, 'different size')
  assert.throws(verify, /크기/)
  rmSync(js)
  assert.throws(verify, /외부/)
  symlinkSync(join(app, 'node_modules/vendor/script.js'), js)
  assert.throws(verify, /외부/)
})

test('정식 버전과 직전 버전, 고정 파일명만 허용한다', () => {
  assert.equal(deltaName(from, to), patch)
  assert.equal(zipName(to), 'WWG-0.10.0-mac-arm64.zip')
  for (const value of ['0.0.3', '0.0.6', '0.0.7', '0.0.05', '0.8.1', '0.8.0', '0.11.0', '0.0.5/..', '0.0.5-rc.1', 'v0.0.5', '']) {
    assert.throws(() => deltaName(value, to))
  }
  assert.equal(options(['delta', '--from', '0.0.3', '--to', '0.0.4']).to, '0.0.4')
  assert.throws(() => options(['zip', '--output', '/tmp']))
  assert.throws(() => options(['delta']))
})

test('정규판을 보호하면서 로컬 첫 테스트판과 다음 정규판에 맞는 패치를 고른다', () => {
  const plan = (from, to, ...args) => patchSources(options(['publish', '--from', from, '--confirm', 'v' + to, ...args], to))
  assert.deepEqual(plan('0.2.0', '0.2.1'), ['0.2.0'])
  assert.deepEqual(plan('0.2.0', '0.2.2', '--patch-from', '0.2.1'), ['0.2.1'])
  assert.deepEqual(plan('0.2.1', '0.2.2'), ['0.2.1'])
  assert.deepEqual(plan('0.2.0', '0.3.0', '--patch-from', '0.2.11'), ['0.2.0', '0.2.11'])
  assert.deepEqual(plan('0.3.0', '0.3.1'), ['0.3.0'])
  assert.deepEqual(plan('0.2.0', '0.3.0', '--full-only'), [])
  for (const bad of ['0.0.9', '0.2.0', '0.2.2', '0.1.1', '0.3.1']) {
    assert.throws(() => plan('0.2.0', '0.2.2', '--patch-from', bad))
  }
  assert.throws(() => plan('0.2.0', '0.2.2', '--patch-from', '0.2.1', '--full-only'))
  assert.throws(() => plan('0.2.0', '0.2.3', '--patch-from', '0.2.1'))
})

test('두 출발점의 패치를 로컬에서 함께 만들고 원격 게시 여부는 읽기 전용으로 확인한다', () => {
  const args = ['--from', '0.2.0', '--patch-from', '0.2.2', '--to', '0.3.0']
  for (const action of ['delta', 'verify']) {
    const config = options([action, ...args])
    assert.deepEqual(patchSources(config), ['0.2.0', '0.2.2'])
    assert.ok(!config.published)
  }
  assert.ok(options(['verify', ...args, '--published']).published)
  assert.throws(() => options(['delta', ...args, '--published']))
  assert.throws(() => options(['verify', '--patch-from', '0.2.2', '--to', '0.3.0']))
  for (const flag of ['--from', '--confirm']) {
    assert.throws(() => options(['publish', flag, 'v1.0.0', '--from', from, '--confirm', 'v' + to], to), /중복/)
  }
})

test('원격 작업에는 정확한 대상 태그가 필요하고 지원 전 패치는 게시하지 않는다', () => {
  const old = ['publish', '--from', '0.0.4', '--confirm', 'v0.1.0']
  assert.throws(() => options(old, '0.1.0'), /full-only/)
  assert.ok(options([...old, '--full-only'], '0.1.0').fullOnly)
  for (const action of ['publish', 'cleanup']) {
    assert.throws(() => options([action, '--from', from], to), /confirm/)
    assert.throws(() => options([action, '--from', from, '--confirm', 'v0.0.9'], to))
    assert.throws(() => options([action, '--from', from, '--to', to], to))
  }
})

test('전체 ZIP만 게시할 때는 로컬 버전을 건너뛰되 이전 공개판과 대상 태그를 확인한다', () => {
  for (const action of ['publish', 'cleanup']) {
    const args = (v) => [action, '--from', v, '--confirm', 'v' + (action === 'publish' ? to : v)]
    assert.equal(options([...args('0.0.4'), '--full-only'], to).from, '0.0.4')
    assert.throws(() => options(args('0.0.4'), to))
    for (const v of [to, '0.0.7', '0.11.0', 'invalid']) {
      assert.throws(() => options([...args(v), '--full-only'], to))
    }
    assert.throws(() => options([action, '--full-only', '--confirm', 'v' + to], to))
  }
})

test('배포 파일은 덮어쓰지 않고 잘못된 해시나 링크를 거부한다', () => temporary(work => {
  const dir = join(work, 'artifacts')
  const path = join(work, patch)
  writeFileSync(path, 'verified')
  const file = describe(path)
  save(file, dir)
  assert.throws(() => save(file, dir), /덮어쓰지/)
  const [copy] = temporary(stage => loadPair(stage, patch, dir))
  assert.equal(copy.sha256, file.sha256)
  writeFileSync(join(dir, patch), 'corrupt')
  assert.throws(() => temporary(stage => loadPair(stage, patch, dir)), /SHA-256/)
  symlinkSync(path, join(dir, zipName(to)))
  assert.throws(() => temporary(stage => loadPair(stage, zipName(to), dir)))
  assert.equal(readFileSync(path, 'utf8'), 'verified')
}))

test('공식 Sparkle 이외의 압축 파일, 잘못된 형식과 전체 ZIP 이상 크기를 거부한다', () => {
  temporary(work => {
    const file = join(work, 'bad.tar.xz')
    writeFileSync(file, 'bad')
    assert.throws(() => binaryDelta(work, file), /SHA-256/)
    assert.ok(!existsSync(join(work, 'sparkle')))
  })
  checkFormat('Patch version 4.2 using LZMA compression with level 6\n')
  for (const bad of ['Patch version 2.0', 'Patch version 4.2 using bzip2 compression', 'corrupt']) {
    assert.throws(() => checkFormat(bad))
  }
  for (const size of [0, -1, 0.25, NaN, 100, 101]) assert.throws(() => checkSize({ size }, { size: 100 }))
  checkSize({ size: 99 }, { size: 100 })
})

test('ZIP 경로, 링크, 권한과 앱의 빌드 버전 및 아키텍처를 확인한다', () => {
  const listing = 'drwxr-xr-x WWG.app/'
  checkArchive('WWG.app/\nWWG.app/Contents/', listing + '\n' + listing + 'Contents/')
  for (const name of ['WWG.app/../file', 'other.app/', '/WWG.app/', 'WWG.app/..\\file']) {
    assert.throws(() => checkArchive(name, listing))
  }
  for (const row of ['lrwxr-xr-x file -> ../outside', 'lrwxr-xr-x file -> /tmp', 'drwxrwxr-x WWG.app/']) {
    assert.throws(() => checkArchive('WWG.app/', row))
  }
  const info = { CFBundleIdentifier: 'app.wwg.desktop', CFBundleExecutable: 'WWG', CFBundleVersion: to, CFBundleShortVersionString: to }
  checkIdentity(info, to, 'arm64')
  for (const key of Object.keys(info)) assert.throws(() => checkIdentity({ ...info, [key]: 'other' }, to, 'arm64'))
  assert.throws(() => checkIdentity(info, to, 'x86_64'))
  const source = { requirement: 'pin', entitlements: new Map([['.', 'jit']]), tree: new Map([['app', { mode: 0o755 }]]) }
  checkCompatibility(source, source)
  assert.throws(() => checkCompatibility(source, { ...source, requirement: 'other' }))
  assert.throws(() => checkCompatibility(source, { ...source, entitlements: new Map() }))
  assert.throws(() => checkCompatibility(source, { ...source, tree: new Map([['app', { mode: 0o644 }]]) }))
})

test('압축을 풀기 전에 중복·별칭·일반 파일 아래 경로와 링크를 통한 쓰기를 차단한다', () => {
  function check(...entries) {
    const names = entries.map(([name]) => 'WWG.app/' + name)
    const rows = entries.map(([, mode = '-rw-r--r--', link], i) => mode + ' ' + names[i] + (link ? ' -> ' + link : ''))
    checkArchive(names.join('\n'), rows.join('\n'))
  }
  check(['Contents/', 'drwxr-xr-x'], ['Contents/data'], ['Alias', 'lrwxr-xr-x', 'Contents/data'])
  for (const entries of [
    [['a'], ['a']], [['A/','drwxr-xr-x'], ['a']], [['a'], ['a/b']],
    [['café'], ['cafe\u0301']], [['a/./b']], [['a//b']], [['a/../b']],
    [['Alias', 'lrwxr-xr-x', 'Contents'], ['alias/b']],
    [['alias/b'], ['Alias', 'lrwxr-xr-x', 'Contents']],
    [['Contents/._Info.plist']], [['Contents/.DS_Store']], [['Contents/.env.local']],
    [['Contents/local-signing.sha1']], [['Contents/signing.p12']], [['file', '-rwsr-xr-x']],
  ]) assert.throws(() => check(...entries), undefined, JSON.stringify(entries))
  assert.throws(() => checkArchive('WWG.app/\nWWG.app/Contents/', 'drwxr-xr-x WWG.app/'))
})

test('서명 전 링크를 따라가지 않으며 복원된 파일 내용·모드·링크를 대조하고 실패해도 임시 사본만 정리한다', () => {
  let scratch
  assert.throws(() => temporary(dir => {
    scratch = dir
    const app = join(dir, 'WWG.app')
    mkdirSync(app)
    const file = join(app, 'payload')
    writeFileSync(file, 'AAA')
    chmodSync(file, 0o666)
    const outside = join(dir, 'outside')
    writeFileSync(outside, 'stable')
    chmodSync(outside, 0o666)
    symlinkSync(outside, join(app, 'external'))
    permissions({ electronPlatformName: 'darwin', appOutDir: dir })
    assert.equal(lstatSync(file).mode & 0o777, 0o644)
    assert.equal(lstatSync(outside).mode & 0o777, 0o666)
    assert.throws(() => inspectTree(app), /외부/)
    const tree = join(dir, 'tree')
    mkdirSync(tree)
    const local = join(tree, 'payload')
    writeFileSync(local, 'AAA')
    chmodSync(local, 0o644)
    symlinkSync('payload', join(tree, 'link'))
    const expected = inspectTree(tree)
    compareTree(expected, inspectTree(tree))
    assert.throws(() => compareTree(expected, new Map(expected).set('link', { link: 'other' })))
    chmodSync(local, 0o755)
    assert.throws(() => compareTree(expected, inspectTree(tree)))
    chmodSync(local, 0o644)
    writeFileSync(local, 'BBB')
    assert.throws(() => compareTree(expected, inspectTree(tree)))
    throw Error('synthetic failure')
  }), /synthetic failure/)
  assert.ok(!existsSync(scratch))
})

const previous = { name: zipName(from), size: 150, sha256: 'a'.repeat(64) }
const files = [zipName(to), zipName(to) + '.sha256', patch, patch + '.sha256'].map((name, i) => ({
  name, size: [160, 90, 20, 98][i], sha256: String(i).repeat(64), path: '/staged/' + name,
}))
function metadata(id, version, members, draft = false) {
  return { id, tag_name: 'v' + version, draft, prerelease: false, assets: members.map(file => ({
    name: file.name, size: file.size, state: 'uploaded', digest: 'sha256:' + file.sha256,
    browser_download_url: `https://github.com/bangak684/WWG/releases/download/v${version}/${file.name}`,
  })) }
}

// No real gh invocation, credentials, network or local release files in these tests.
function scenario(action, members = files, onUpload) {
  const old = metadata(5, from, [previous])
  const draft = metadata(6, to, members, true)
  const latest = metadata(6, to, members)
  const listed = [old]
  const laterPage = []
  const config = { action, from, to, confirm: 'v' + (action === 'publish' ? to : from) }
  const artifacts = { files: members, previous, commit }
  const refs = { local: commit, stable: commit, tag: commit }
  let published = action === 'cleanup' || action === 'verify'
  const writes = []
  const gh = args => {
    if (args[0] === 'release') {
      assert.deepEqual(args.slice(0, 6), ['release', 'create', 'v' + to, '--repo', 'github.com/bangak684/WWG', '--draft'])
      assert.ok(args.includes('--verify-tag'))
      assert.equal(args.includes('--notes-from-tag'), !!config.tagNotes)
      assert.equal(args.includes('--generate-notes'), !config.tagNotes)
      assert.deepEqual(args.slice(-members.length), members.map(file => file.path))
      writes.push('draft')
      listed.push(draft)
      onUpload?.(old, listed)
      return ''
    }
    assert.deepEqual(args.slice(0, 3), ['api', '--hostname', 'github.com'])
    const path = args[3]
    if (path.endsWith('/commits/refs/tags/v' + to)) return refs.tag
    if (path.endsWith('/commits/refs/heads/stable')) return refs.stable
    if (args.includes('PATCH')) {
      assert.equal(path, 'repos/bangak684/WWG/releases/6')
      writes.push('publish')
      published = true
      return JSON.stringify(latest)
    }
    if (args.includes('DELETE')) {
      assert.equal(path, 'repos/bangak684/WWG/releases/5')
      writes.push('remove old')
      return ''
    }
    if (path.endsWith('/latest')) return JSON.stringify(published ? latest : old)
    if (path.endsWith('/tags/v' + from)) return JSON.stringify(old)
    if (path.endsWith('/tags/v' + to)) return JSON.stringify(latest)
    if (path.endsWith('?per_page=100')) {
      if (args.includes('--paginate') && args.includes('--slurp')) return JSON.stringify([listed, laterPage])
      return JSON.stringify(listed)
    }
    assert.fail('unknown request ' + path)
  }
  return { old, draft, latest, writes, listed, laterPage, config, artifacts, refs,
    run: () => remote(config, artifacts, gh, () => refs.local) }
}

test('배포 ZIP의 커밋과 로컬·stable·태그가 일치해야 초안 생성과 공개를 허용한다', () => {
  for (const ref of ['local', 'stable', 'tag']) {
    const before = scenario('publish')
    before.refs[ref] = 'ab'.repeat(20)
    assert.throws(before.run, /커밋/)
    assert.deepEqual(before.writes, [])
    const changed = scenario('publish', files, () => { changed.refs[ref] = 'ab'.repeat(20) })
    assert.throws(changed.run, /커밋/)
    assert.deepEqual(changed.writes, ['draft'])
  }
  for (const invalid of ['', undefined, 'bc'.repeat(18), 'bc'.repeat(20) + '\n']) {
    const s = scenario('publish')
    s.artifacts.commit = invalid
    assert.throws(s.run, /커밋/)
    assert.deepEqual(s.writes, [])
  }
})

test('공개 후 재검사는 새 초안 생성·게시·삭제 없이 파일과 최신 릴리스를 대조한다', () => {
  const s = scenario('verify')
  s.config.published = true
  s.config.from = undefined
  s.run()
  s.latest.assets[1].size++
  assert.throws(s.run, /GitHub 파일/)
  assert.deepEqual(s.writes, [])
})

test('재검사에서 서명본과 다른 원격 태그를 감지하고 이후 stable 변경과 예전 ZIP은 허용한다', () => {
  const s = scenario('verify')
  s.config.published = true
  s.refs.local = s.refs.stable = 'ab'.repeat(20)
  s.run()
  s.refs.tag = s.refs.stable
  assert.throws(s.run, /커밋/)
  s.artifacts.commit = ''
  assert.throws(s.run, /커밋/)
  delete s.artifacts.commit
  s.run()
  assert.deepEqual(s.writes, [])
})

test('명시한 경우에만 주석 태그의 설명을 릴리스 노트에 사용한다', () => {
  const s = scenario('publish')
  const config = options(['publish', '--from', from, '--confirm', 'v' + to, '--notes-from-tag'], to)
  assert.equal(config.tagNotes, true)
  Object.assign(s.config, config)
  s.run()
  assert.deepEqual(s.writes, ['draft', 'publish'])
  assert.throws(() => options(['verify', '--notes-from-tag']))
})

test('첫 페이지 밖의 동일 태그 초안과 공개판도 업로드 전에 차단한다', () => {
  for (const draft of [true, false]) for (const page of ['listed', 'laterPage']) {
    const s = scenario('publish')
    s[page].push(metadata(7, to, files, draft))
    assert.throws(s.run, /이미/)
    assert.deepEqual(s.writes, [])
  }
  const race = scenario('publish', files, (_, listed) => listed.push(metadata(7, to, files, true)))
  assert.throws(race.run, /초안/)
  assert.deepEqual(race.writes, ['draft'])
})

test('앱이 같은 정규판으로 인식하는 v 없는 태그도 중복 게시하지 않는다', () => {
  const other = { ...metadata(7, to, files), tag_name: to }
  const existing = scenario('publish')
  existing.laterPage.push(other)
  assert.throws(existing.run, /이미/)
  assert.deepEqual(existing.writes, [])
  const race = scenario('publish', files, (_, listed) => listed.push(other))
  assert.throws(race.run, /초안/)
  assert.deepEqual(race.writes, ['draft'])
})

test('추가 패치 출발점은 로컬 전환판이거나 공개한 테스트판 원본이어야 한다', () => {
  const version = '0.9.2'
  const extra = { ...previous, name: zipName(version), sha256: 'c'.repeat(64) }
  const publish = onUpload => {
    const s = scenario('publish', files, onUpload)
    s.config.patchFrom = version
    s.artifacts.extra = extra
    s.listed.push({ ...metadata(7, version, [extra]), prerelease: true })
    return s
  }
  const valid = publish()
  valid.run()
  assert.deepEqual(valid.writes, ['draft', 'publish'])
  const local = publish()
  local.listed.pop()
  local.run()
  assert.deepEqual(local.writes, ['draft', 'publish'])
  for (const change of [
    item => { item.assets[0].size++ }, item => { item.draft = true },
    item => { item.prerelease = false }, item => { item.assets[0].digest = null },
  ]) {
    const s = publish()
    change(s.listed[1])
    assert.throws(s.run)
    assert.deepEqual(s.writes, [])
  }
  for (const change of [
    items => { items[1].assets[0].size++ }, items => { items.splice(1, 1) }, items => { items[1].id++ },
  ]) {
    const s = publish((_, listed) => change(listed))
    assert.throws(s.run)
    assert.deepEqual(s.writes, ['draft'])
  }
})

test('초안 파일을 검증하고 최신으로 게시한다. 삭제는 별도 명령에서만 허용한다', () => {
  for (const assets of [files, files.slice(0, 2)]) {
    const publish = scenario('publish', assets)
    publish.run()
    assert.deepEqual(publish.writes, ['draft', 'publish'])
    const cleanup = scenario('cleanup', assets)
    cleanup.run()
    assert.deepEqual(cleanup.writes, ['remove old'])
  }
})

test('직전 공개 ZIP과 다른 패치 출발점, 잘못된 초안, 검증되지 않은 최신 릴리스를 거부한다', () => {
  const mismatch = scenario('publish')
  mismatch.old.assets[0].digest = 'sha256:' + 'b'.repeat(64)
  assert.throws(mismatch.run)
  assert.deepEqual(mismatch.writes, [])
  for (const change of [
    item => { item.assets.pop() }, item => { item.assets[0].size++ }, item => { item.assets[2].digest = null },
    item => { item.assets[1].state = 'new' }, item => { item.prerelease = true }, item => { item.tag_name = 'v0.0.7' },
  ]) {
    const publish = scenario('publish')
    change(publish.draft)
    assert.throws(publish.run)
    assert.deepEqual(publish.writes, ['draft'])
    const cleanup = scenario('cleanup')
    change(cleanup.latest)
    assert.throws(cleanup.run)
    assert.deepEqual(cleanup.writes, [])
  }
  const wrongURL = scenario('cleanup')
  wrongURL.latest.assets[0].browser_download_url = 'https://example.org/fake.zip'
  assert.throws(wrongURL.run)
  assert.deepEqual(wrongURL.writes, [])
})

test('업로드 중 출발 ZIP이 바뀌면 초안에서 멈추고 게시 후 검증이 실패해도 이전 버전을 보존한다', () => {
  const changed = scenario('publish', files, old => { old.assets[0].size++ })
  assert.throws(changed.run, /GitHub 파일/)
  assert.deepEqual(changed.writes, ['draft'])
  const failed = scenario('publish')
  failed.latest.assets[2].digest = null
  assert.throws(failed.run, /GitHub 파일/)
  assert.deepEqual(failed.writes, ['draft', 'publish'])
})

test('테스트판은 정규판에서 시작해 마지막 번호만 올리고 첫 패치도 허용한다', () => {
  const one = '0.10.9', two = '0.10.10'
  assert.equal(zipName(two), 'WWG-0.10.10-mac-arm64.zip')
  assert.equal(deltaName(one, two), 'WWG-0.10.9-to-0.10.10-mac-arm64.delta')
  assert.equal(deltaName(two, '0.10.11'), 'WWG-0.10.10-to-0.10.11-mac-arm64.delta')
  assert.equal(deltaName(to, '0.11.0'), 'WWG-0.10.0-to-0.11.0-mac-arm64.delta')
  assert.equal(deltaName('0.11.0', '1.0.0'), 'WWG-0.11.0-to-1.0.0-mac-arm64.delta')
  assert.equal(zipName('0.10.256'), 'WWG-0.10.256-mac-arm64.zip')
  for (const n of ['0.0.0', '0.0.01', '0.10.01', '0.0.7-test.1', '0.10.9007199254740992']) assert.throws(() => zipName(n))
  assert.equal(deltaName('0.2.0', '0.2.1'), 'WWG-0.2.0-to-0.2.1-mac-arm64.delta')
  assert.equal(options(['publish', '--from', '0.2.0', '--confirm', 'v0.2.1'], '0.2.1').to, '0.2.1')
  assert.throws(() => options(['zip'], '0.0.10'), /기존 배포본/)
  assert.throws(() => options(['publish', '--from', '0.2.0', '--confirm', 'v0.3.1', '--full-only'], '0.3.1'), /같은 부 버전/)
  assert.throws(() => deltaName(to, two))
  assert.throws(() => deltaName(one, '0.1.0'))
  assert.throws(() => options(['cleanup', '--from', to, '--confirm', 'v' + to, '--full-only'], one), /다른 채널/)
  assert.throws(() => options(['publish', '--from', one, '--confirm', 'v0.11.0', '--full-only'], '0.11.0'), /직전 정규판/)
  assert.equal(options(['publish', '--from', to, '--confirm', 'v' + one, '--full-only'], one).to, one)
  assert.equal(options(['publish', '--from', one, '--confirm', 'v' + two], two).to, two)
  assert.equal(options(['publish', '--from', '0.0.6', '--confirm', 'v0.2.0', '--full-only'], '0.2.0').to, '0.2.0')
  assert.throws(() => options(['publish', '--from', '0.11.0', '--confirm', 'v1.1.0', '--full-only'], '1.1.0'), /1.0.0/)
  assert.equal(options(['publish', '--from', '0.11.0', '--confirm', 'v1.0.0'], '1.0.0').to, '1.0.0')
  const info = { CFBundleIdentifier: 'app.wwg.desktop', CFBundleExecutable: 'WWG', CFBundleVersion: two, CFBundleShortVersionString: two }
  checkIdentity(info, two, 'arm64')
  assert.throws(() => checkIdentity(info, one, 'arm64'))
  assert.throws(() => checkIdentity(info, '0.10.0', 'arm64'))
})

test('테스트판 게시와 정리 시 최신 정규판을 유지하고 테스트판만 교체한다', () => {
  const one = '0.10.1', two = '0.10.2'
  const assets = value => files.slice(0, 2).map(f => ({ ...f, name: f.name.replace(to, value), path: f.path.replace(to, value) }))
  const stable = metadata(6, to, assets(to))
  const old = { ...metadata(4, '0.9.99', [], false), prerelease: true }
  const releases = [stable, old]
  const writes = []
  let draft
  function gh(args) {
    if (args[0] === 'release') {
      assert.ok(args.includes('--draft') && args.includes('--prerelease') && args.includes('--latest=false'))
      const target = args[2].slice(1)
      draft = { ...metadata(releases.length + 5, target, assets(target), true), prerelease: true }
      releases.push(draft)
      writes.push(args[2])
      return ''
    }
    const path = args[3]
    if (path.includes('/commits/refs/tags/v')) return commit
    if (args.includes('PATCH')) {
      assert.ok(args.includes('prerelease=true') && args.includes('make_latest=false'))
      assert.ok(path.endsWith('/' + draft.id))
      draft.draft = false
      return JSON.stringify(draft)
    }
    if (args.includes('DELETE')) {
      assert.ok(path.endsWith('/7'))
      writes.push('delete-test-1')
      releases.splice(2, 1)
      return ''
    }
    if (path.endsWith('/latest')) return JSON.stringify(stable)
    if (path.endsWith('?per_page=100')) return JSON.stringify(args.includes('--slurp') ? [releases] : releases)
    if (path.endsWith('/tags/v' + one)) return JSON.stringify(releases[2])
    assert.fail('unknown request ' + path)
  }
  const run = (action, old, target) => remote({
    action, from: old, to: target, confirm: 'v' + (action === 'publish' ? target : old),
  }, { files: assets(target), previous: assets(old)[0], commit }, gh, () => commit)
  assert.throws(() => run('publish', to, '0.11.1'), /최신 정규판/)
  run('publish', to, one)
  assert.throws(() => run('cleanup', to, one), /다른 채널/)
  assert.throws(() => run('publish', to, two), /공개 상태/)
  run('publish', one, two)
  run('cleanup', one, two)
  assert.deepEqual(writes, ['v' + one, 'v' + two, 'delete-test-1'])
  assert.deepEqual(releases.map(r => [r.tag_name, r.prerelease]), [['v' + to, false], [old.tag_name, true], ['v' + two, true]])
})
