import { createHash } from 'node:crypto'
import {
  closeSync, constants, copyFileSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  readFileSync, readSync, rmSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const project = fileURLToPath(new URL('../../', import.meta.url))
export const release = join(project, 'release')
export const current = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8')).version

export function version(value) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value) ||
    !value.split('.').map(Number).every(Number.isSafeInteger)) throw Error('0.0.4와 같은 정식 버전 번호가 필요합니다.')
  return value
}

export function zipName(to) {
  return 'WWG-' + version(to) + '-mac-arm64.zip'
}

export function deltaName(from, to) {
  const [a, b, c] = version(from).split('.').map(Number)
  const next = [`${a}.${b}.${c + 1}`, `${a}.${b + 1}.0`, `${a + 1}.0.0`]
  if (!next.includes(version(to))) throw Error('직전 정식 버전에서 다음 버전으로만 패치를 만들 수 있습니다.')
  return `WWG-${from}-to-${to}-mac-arm64.delta`
}

// The callback and subprocesses are synchronous. Only remove a private directory we created.
export function temporary(run, prefix = join(tmpdir(), 'wwg-release-')) {
  const dir = mkdtempSync(resolve(prefix))
  try {
    return run(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 2 })
  }
}

const buffer = Buffer.allocUnsafe(1024 * 1024)
export function sha256(path) {
  const hash = createHash('sha256')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    let count
    while ((count = readSync(fd, buffer)) > 0) hash.update(buffer.subarray(0, count))
    return hash.digest('hex')
  } finally {
    closeSync(fd)
  }
}

export function describe(path) {
  const stat = lstatSync(path)
  if (!stat.isFile() || !Number.isSafeInteger(stat.size) || stat.size <= 0) throw Error('비어 있거나 잘못된 파일입니다. ' + path)
  return { name: basename(path), path, size: stat.size, sha256: sha256(path) }
}

function checksum(file) {
  return file.sha256 + '  ' + file.name + '\n'
}

function checkDirectory(dir) {
  if (!lstatSync(dir).isDirectory()) throw Error('일반 배포 폴더가 필요합니다. ' + dir)
}

export function requireNew(name, dir = release) {
  mkdirSync(dir, { recursive: true })
  checkDirectory(dir)
  for (const file of [name, name + '.sha256']) {
    if (lstatSync(join(dir, file), { throwIfNoEntry: false })) throw Error('기존 파일을 덮어쓰지 않습니다. ' + file)
  }
}

// Stage on the destination volume, then expose complete files without replacing prior builds.
export function save(file, dir = release) {
  requireNew(file.name, dir)
  temporary(stage => {
    const target = join(stage, file.name)
    copyFileSync(file.path, target, constants.COPYFILE_EXCL)
    if (sha256(target) !== file.sha256) throw Error('복사 중 파일이 변경되었습니다. ' + file.name)
    writeFileSync(target + '.sha256', checksum(file), { flag: 'wx' })
    linkSync(target, join(dir, file.name))
    linkSync(target + '.sha256', join(dir, file.name + '.sha256'))
  }, join(dir, '.wwg-stage-'))
}

// Use the same private copies for checking, extracting and uploading.
export function loadPair(work, name, dir = release) {
  checkDirectory(dir)
  for (const member of [name, name + '.sha256']) {
    const source = join(dir, member)
    const stat = lstatSync(source)
    if (!stat.isFile() || (member.endsWith('.sha256') && stat.size > 512)) throw Error('잘못된 배포 파일입니다. ' + member)
    copyFileSync(source, join(work, member), constants.COPYFILE_EXCL)
  }
  const file = describe(join(work, name))
  const sum = describe(file.path + '.sha256')
  if (readFileSync(sum.path, 'utf8').trimEnd() !== checksum(file).trimEnd()) throw Error('SHA-256 또는 파일명이 다릅니다. ' + name)
  return [file, sum]
}
