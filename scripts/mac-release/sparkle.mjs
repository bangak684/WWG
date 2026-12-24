import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe } from './files.mjs'

// Electron v45.7.0 DEPS pins 79bc9e872948e47877e76f194cb0c8e0412b0b90 (Sparkle 2.9.5).
// https://api.github.com/repos/sparkle-project/Sparkle/releases/tags/2.9.5
const archive = 'Sparkle-2.9.5.tar.xz'
const url = 'https://github.com/sparkle-project/Sparkle/releases/download/2.9.5/' + archive
const digest = '015336b601493e05c237964954bff6191370003d94edefe663724c88840d73cc'

export function binaryDelta(work, offlineArchive) {
  const file = join(work, archive)
  if (offlineArchive) copyFileSync(offlineArchive, file)
  else execFileSync('/usr/bin/curl', [
    '-q', '--fail', '--silent', '--show-error', '--location', '--proto', '=https', '--proto-redir', '=https',
    '--connect-timeout', '15', '--max-time', '120', '--max-filesize', '15557500', '--output', file, url,
  ])
  const info = describe(file)
  if (info.size !== 15557500 || info.sha256 !== digest) throw Error('Sparkle 2.9.5 공식 배포본의 SHA-256 또는 크기가 다릅니다.')
  const dir = join(work, 'sparkle')
  mkdirSync(dir)
  execFileSync('/usr/bin/tar', ['-xf', file, '-C', dir, 'bin/BinaryDelta'])
  return join(dir, 'bin/BinaryDelta')
}

export function checkFormat(text) {
  if (!/^Patch version 4\.\d+ using lzma compression( with level \d+)?$/i.test(text.trim())) {
    throw Error('패치 형식 또는 압축 방식이 다릅니다. ' + text.trim())
  }
}

export function checkSize(patch, zip) {
  if (!Number.isSafeInteger(patch.size) || patch.size <= 0 || patch.size >= zip.size) {
    throw Error('패치가 비어 있거나 전체 ZIP보다 작지 않습니다. 전체 ZIP을 사용하세요.')
  }
}
