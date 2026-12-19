import { isUtf8 } from 'node:buffer'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, mkdir, open, readdir, realpath, rename, rmdir, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, parse } from 'node:path'
import { promisify } from 'node:util'

import { redactCredentials } from './redact'

const run = promisify(execFile)
const MAX_FILES = 5000
const MAX_FILE = 1024 * 1024
const MAX_TOTAL = 32 * MAX_FILE
const MAX_CHANGES = 250
const UNSAFE = '보호 대상이거나 파일 상태가 바뀌었습니다.'
const LIMIT = '프로젝트가 너무 큽니다. 더 작은 작업 폴더를 열어 주세요.'
const CHANGED = '작업 폴더 또는 Git 기준점이 바뀌었습니다.'
const excluded = /^(?:\.git|\.hg|\.svn|\.ssh|\.gnupg|\.aws|\.kube|\.config|\.local|\.npm|\.docker|\.wwg|\.codex|\.claude|\.dsh|wwg-profiles|\.paseo|\.vscode|\.idea|\.venv|__pycache__|vendor|node_modules|\.yarn|\.pnpm-store|target|dist|out|build|coverage|release|\.next|\.nuxt|\.cache|\.turbo|\.output|deriveddata|\.gradle|\.DS_Store)$/i
const secret = /(?:^\.env|^\.?(?:npmrc|netrc|pypirc|git-credentials|gitconfig|yarnrc|authinfo)|^id_(?:ed|dsa|rsa|ecdsa)|\.(?:pem|pfx|der|p12|jks|key|keychain|kdbx|crt|cer|mobileprovision)$|(?:^|[._-])(?:secret[s]?|credentials?|auth|tokens?|passwords?|api[-_]?key|private[-_]?key|service[-_]?account)(?:$|[._-]))/i
const binary = /\.(?:png|jpeg|jpg|webp|bmp|gif|avif|heic|tiff|ico|mp[34]|m4a|wav|mov|webm|zip|bz2|tgz|gz|tar|7z|rar|pdf|sqlite3?|db|dmg|wasm|node|dylib|exe|dll|o|a|so|woff2?|ttf|class|jar|map|lockb|log)$/i
const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'
const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex')
const normal = (s: string) => s.normalize('NFD')
export function allowed(name: string) {
  return !!name && !isAbsolute(name) && !/[\u0000-\u001f\u007f\\\u202a-\u202e\u2066-\u2069\ufffd]/.test(name) &&
    name.split('/').every(p => !!p && p !== '.' && p !== '..' && !excluded.test(p) && !secret.test(p) && !p.startsWith('.wwg-')) && !binary.test(name)
}

type File = { text: string; mode: number }
export type Change = { path: string; before: File | null; after: string | null }
export type Checkpoint = { anchor: string; changes: Change[]; skipped: number }
export type Capture = { root: string; anchor: string; files: Map<string, File>; skipped: Set<string> }
const fingerprint = (f: File | null) => f === null ? null : f.mode + ':' + sha(f.text)
const fail = (reason: string): never => { throw new Error(reason) }

async function git(dir: string, args: string[]) {
  return (await run('/usr/bin/git', ['-C', dir, '-c', 'core.fsmonitor=false', '-c', 'core.precomposeunicode=false', ...args],
    { env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, timeout: 2500, maxBuffer: 2 * MAX_FILE })).stdout
}

async function location(dir: string) {
  const root = await realpath(dir)
  if (root === parse(root).root || root === homedir() || ['/Users', '/Applications', '/Library', '/private/tmp', '/System'].includes(root)) fail('먼저 프로젝트 폴더를 열어 주세요.')
  const stat = await lstat(root)
  if (!stat.isDirectory()) fail(CHANGED)
  let repo = false
  for (let at = root; dirname(at) !== at; at = dirname(at)) {
    const dot = await lstat(join(at, '.git')).catch(e => missing(e) ? null : Promise.reject(e))
    if (dot) { if (dot.isSymbolicLink()) fail(UNSAFE); repo = true; break }
  }
  const base = repo ? await git(root, ['rev-parse', '--git-dir', '--abbrev-ref', 'HEAD']).catch(async () => {
    // 첫 커밋이 없는 저장소도 브랜치를 식별한다.
    return git(root, ['symbolic-ref', 'HEAD'])
  }) : ''
  const head = repo ? await git(root, ['rev-parse', '--verify', 'HEAD']).catch(() => 'unborn') : ''
  return { root, repo, anchor: sha(JSON.stringify([root, stat.dev, stat.ino, base, head])) }
}

async function parentSafe(root: string, path: string, created?: string[]) {
  if (!allowed(path)) fail(UNSAFE)
  let at = root
  const parts = path.split('/').slice(0, -1)
  for (const part of ['', ...parts]) {
    if (part) at = join(at, part)
    let info = await lstat(at).catch(e => missing(e) ? null : Promise.reject(e))
    if (!info && part && created) {
      await mkdir(at)
      created.push(at)
      info = await lstat(at)
    }
    if (!info) { if (!part) fail(CHANGED); return false }
    if (!info.isDirectory() || info.isSymbolicLink()) fail(UNSAFE)
  }
  if (normal(await realpath(at)) !== normal(at)) fail(UNSAFE)
  return true
}

// 기호·하드 링크, 장치, 잘못된 UTF-8, 읽는 동안 바뀐 파일을 저장하거나 덮어쓰지 않는다.
async function readText(path: string): Promise<File | null> {
  const info = await lstat(path).catch(e => missing(e) ? null : Promise.reject(e))
  if (!info) return null
  if (!info.isFile() || info.nlink !== 1 || info.size > MAX_FILE || info.mode & 0o7000) fail(UNSAFE)
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const opened = await file.stat()
    if (!opened.isFile() || opened.ino !== info.ino || opened.dev !== info.dev || opened.nlink !== 1 || opened.size > MAX_FILE) fail(UNSAFE)
    const bytes = Buffer.alloc(opened.size + 1)
    let n = 0
    while (n < bytes.length) {
      const { bytesRead } = await file.read(bytes, n, bytes.length - n, n)
      if (!bytesRead) break
      n += bytesRead
    }
    const now = await file.stat()
    const data = bytes.subarray(0, n)
    if (n !== opened.size || now.ctimeMs !== opened.ctimeMs || now.size !== n || !isUtf8(data) || data.includes(0)) fail(UNSAFE)
    const text = data.toString()
    if (redactCredentials(text) !== text || /-----BEGIN (?:[A-Z ]*PRIVATE KEY|OPENSSH PRIVATE KEY)-----/.test(text) || text.startsWith('version https://git-lfs.github.com/spec/')) fail(UNSAFE)
    return { text, mode: now.mode & 0o777 }
  } finally { await file.close() }
}

async function walk(root: string, skipped: Set<string>) {
  const dirs = ['']
  const paths: string[] = []
  let count = 0
  for (const dir of dirs) {
    if (dir && !await parentSafe(root, dir + '/file')) fail(CHANGED)
    for (const ent of await readdir(join(root, dir), { withFileTypes: true })) {
      if (++count > MAX_FILES * 2) fail(LIMIT)
      const path = dir ? dir + '/' + ent.name : ent.name
      if (!allowed(path) || ent.isSymbolicLink()) { skipped.add(path); continue }
      if (ent.isDirectory()) {
        if (await lstat(join(root, path, '.git')).catch(e => missing(e) ? null : Promise.reject(e))) skipped.add(path)
        else dirs.push(path)
      } else if (ent.isFile()) paths.push(path)
      else skipped.add(path)
    }
  }
  return paths
}

export async function capture(dir: string, include?: (path: string) => boolean): Promise<Capture> {
  const { root, repo, anchor } = await location(dir)
  const skipped = new Set<string>()
  const files = new Map<string, File>()
  let paths: string[]
  if (repo) {
    const list = ['ls-files', '-z', '--exclude-standard', '--others']
    const [names, ignored] = await Promise.all([
      git(root, [...list, '--cached', '--', '.']),
      git(root, [...list, '--ignored', '--directory', '--', '.']),
    ])
    for (const name of ignored.split('\0')) if (name) skipped.add(name.replace(/\/$/, ''))
    paths = [...new Set(names.split('\0').filter(Boolean))]
  } else paths = await walk(root, skipped)
  if (include) paths = paths.filter(include)
  if (paths.length > MAX_FILES) fail(LIMIT)
  // 한 번에 여는 수를 제한한다. 대형 프로젝트에서 매번 전체 바이너리를 읽지 않는다.
  let total = 0
  let index = 0
  let over = false
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (index < paths.length && !over) {
      const path = paths[index++]
      if (!allowed(path)) { skipped.add(path); continue }
      try {
        if (!await parentSafe(root, path)) continue
        const data = await readText(join(root, path))
        if (!data) continue
        total += Buffer.byteLength(data.text)
        if (total > MAX_TOTAL) { over = true; break }
        files.set(path, data)
      } catch { skipped.add(path) }
    }
  }))
  if (over) fail(LIMIT)
  return { root, anchor, files, skipped }
}

function protectedPath(set: Set<string>, path: string) {
  for (let at = path; at !== '.'; at = dirname(at)) if (set.has(at)) return true
  return false
}

export function difference(before: Capture, after: Capture): Checkpoint {
  if (before.anchor !== after.anchor) fail(CHANGED)
  const changes: Change[] = []
  const skipped = new Set([...before.skipped, ...after.skipped])
  let bytes = 0
  for (const path of new Set([...before.files.keys(), ...after.files.keys()])) {
    if (protectedPath(skipped, path)) continue
    const a = before.files.get(path) ?? null
    const b = after.files.get(path) ?? null
    if (a?.text === b?.text && a?.mode === b?.mode) continue
    bytes += Buffer.byteLength(a?.text ?? '') + Buffer.byteLength(b?.text ?? '')
    if (changes.length >= MAX_CHANGES || bytes > 6 * MAX_FILE) fail('한 차례에 변경한 파일이 너무 많아 복원 지점을 저장하지 못했습니다.')
    changes.push({ path, before: a, after: fingerprint(b) })
  }
  return { anchor: before.anchor, changes, skipped: skipped.size }
}
// 1차례의 쓰기 뒤에 다른 편집이 끼었다면 최근 결과가 같아도 그 경계를 건너지 않는다.
function merge(points: Checkpoint[]) {
  const chain = new Map<string, Change>()
  const conflicts = new Set<string>()
  for (const point of points) for (const edit of point.changes) {
    if (!allowed(edit.path)) fail(UNSAFE)
    const prior = chain.get(edit.path)
    if (prior && prior.after !== fingerprint(edit.before)) conflicts.add(edit.path)
    chain.set(edit.path, { ...edit, before: prior ? prior.before : edit.before })
  }
  if (chain.size > MAX_CHANGES) fail('더 최근의 질문에서 먼저 되돌려 주세요.')
  return { conflicts, chain }
}

type Operation = { path: string; want: File | null; current: File | null }
const kindOf = (op: Operation) => !op.want ? '삭제' : !op.current ? '복원' : '수정'
const linesOf = (a: string[], n: number) => a.length > n ? [...a.slice(0, n), '… 외 ' + (a.length - n) + '개'] : a
async function currentFile(root: string, path: string) {
  return await parentSafe(root, path) ? await readText(join(root, path)) : null
}

// 같은 폴더의 임시 파일에 먼저 쓴다. 기존 파일은 해시 검증 뒤 잠깐 옮겨 두고,
// 대상에 새 파일이 먼저 생기면 link의 EEXIST로 중단한다. rename으로 덮지 않는다.
async function applyOne(root: string, op: Operation) {
  const { path, current, want } = op
  const dest = join(root, path)
  const id = join(dirname(dest), '.wwg-' + randomUUID())
  const tmp = id + '.new'
  const old = id + '.old'
  const dirs: string[] = []
  let pending = false
  let moved = false
  let placed = false
  try {
    if (fingerprint(await currentFile(root, path)) !== fingerprint(current)) fail(UNSAFE)
    if (want) {
      if (Buffer.byteLength(want.text) > MAX_FILE || want.mode !== (want.mode & 0o777)) fail(UNSAFE)
      await parentSafe(root, path, dirs)
      const fh = await open(tmp, 'wx', 0o600)
      pending = true
      try { await fh.writeFile(want.text); await fh.chmod(want.mode); await fh.sync() } finally { await fh.close() }
    }
    if (!await parentSafe(root, path)) fail(UNSAFE)
    if (current) {
      await rename(dest, old)
      moved = true
      if (fingerprint(await readText(old)) !== fingerprint(current)) fail(UNSAFE)
    }
    if (want) {
      if (!await parentSafe(root, path)) fail(UNSAFE)
      await link(tmp, dest)
      placed = true
    }
    if (moved) {
      await unlink(old)
      moved = false
    }
  } catch (err) {
    if (moved && !placed) {
      try {
        if (!await parentSafe(root, path)) fail(UNSAFE)
        await link(old, dest)
        await unlink(old)
      } catch { throw new Error('기존 파일을 보존했습니다. 다음 파일을 확인해 주세요. ' + old) }
    }
    if (placed) throw new Error('이전 파일이 남았습니다. ' + old)
    throw err
  } finally {
    if (pending && await parentSafe(root, path).catch(() => false)) await unlink(tmp).catch(() => {})
    if (!placed) for (const dir of dirs.reverse()) await rmdir(dir).catch(() => {})
  }
}

type Ask = (message: string, more?: boolean) => Promise<boolean>
export type Restored = { message: string; inverse?: Checkpoint }
export async function restoreFiles(dir: string, points: Checkpoint[], ask: Ask, undo = false, protect?: (inverse: Checkpoint) => Promise<void>): Promise<Restored | null> {
  const { root, anchor } = await location(dir)
  if (points.some(p => p.anchor !== anchor)) fail(CHANGED)
  const { chain, conflicts } = merge(points)
  const ops: Operation[] = []
  let bytes = 0
  for (const { path, before, after } of chain.values()) {
    if (conflicts.has(path) || fingerprint(before) === after) continue
    try {
      const current = await currentFile(root, path)
      if (fingerprint(current) !== after) { conflicts.add(path); continue }
      bytes += Buffer.byteLength(current?.text ?? '')
      ops.push({ path, want: before, current })
    } catch { conflicts.add(path) }
  }
  if (bytes > 6 * MAX_FILE) fail('취소용 복사본이 너무 큽니다. 더 최근 질문에서 먼저 되돌려 주세요.')
  const skipped = () => conflicts.size ? ' 별도 수정 또는 보호 대상 ' + conflicts.size + '개는 건드리지 않았습니다.' : ''
  if (!ops.length) return { message: '되돌릴 수 있는 파일 변경이 없습니다.' + skipped() }
  // 목록이 길어도 삭제할 파일 이름을 숨기지 않는다. 마지막 목록까지 확인해야 쓰기 시작한다.
  const pages = Math.ceil(ops.length / 14)
  for (let i = 0; i < pages; i++) {
    const more = i + 1 < pages
    const preview = [
      undo ? '직전 파일 되돌리기를 취소할까요?' : '이 질문을 보내기 직전으로 파일 ' + ops.length + '개를 되돌릴까요?',
      '대화와 Git 기록은 유지됩니다. 작업 중 직접 편집한 내용도 포함될 수 있습니다.',
      ...(pages > 1 ? ['목록 ' + (i+1) + ' / ' + pages + (more ? ' · 마지막 목록을 확인한 뒤 적용합니다.' : ' · 전체 목록에 적용합니다.')] : []),
      ...ops.slice(i*14, (i+1)*14).map(op => kindOf(op) + '  ' + op.path),
      ...(conflicts.size ? ['별도 수정 또는 보호로 제외', ...linesOf([...conflicts], 4)] : []),
      ...(points.some(p => p.skipped) ? ['바이너리·민감 파일 등 기록하지 않은 항목은 제외합니다.'] : []),
    ].join('\n')
    if (!await ask(preview, more)) return null
  }
  if ((await location(dir)).anchor !== anchor) fail(CHANGED)
  // 확인창이 열린 사이의 변경도 보호한다. 최신 상태가 다르면 쓰기 전에 전부 중단한다.
  for (const op of ops) if (fingerprint(await currentFile(root, op.path)) !== fingerprint(op.current)) fail('확인하는 동안 파일이 변경되어 중단했습니다. 다시 확인해 주세요.')
  const inverse = (op: Operation): Change => ({ path: op.path, before: op.current, after: fingerprint(op.want) })
  if (protect) await protect({ anchor, changes: ops.map(inverse), skipped: conflicts.size })
  const changes: Change[] = []
  let warning = ''
  if (protect) {
    try {
      if ((await location(dir)).anchor !== anchor) fail(CHANGED)
      for (const op of ops) if (fingerprint(await currentFile(root, op.path)) !== fingerprint(op.current)) fail(UNSAFE)
    } catch {
      return { message:'취소용 사본을 준비하는 동안 파일이나 작업 폴더가 바뀌어 되돌리지 않았습니다.' }
    }
  }
  for (const op of ops) {
    try {
      await applyOne(root, op)
      changes.push(inverse(op))
    } catch (error) {
      conflicts.add(op.path)
      warning = ' ' + op.path + '에서 중단했습니다. ' + (error instanceof Error ? error.message : UNSAFE)
      break
    }
  }
  const message = '파일 ' + changes.length + '개를 ' + (undo ? '되살렸습니다.' : '되돌렸습니다.') + skipped() + warning
  return { message, ...(changes.length ? { inverse: { anchor, changes, skipped: conflicts.size } } : {}) }
}
