import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isLocalLink, type RevealResult } from '../shared/links'

function linkPath(ref: string): string | null {
  if (!isLocalLink(ref)) return null
  try {
    const raw = ref.split(/[?#]/, 1)[0]
    if (/%2f|%5c/i.test(raw)) return null
    const path = /^file:/i.test(raw) ? fileURLToPath(raw) : decodeURIComponent(raw)
    if (!isLocalLink(path) || /^file:/i.test(path)) return null
    return path.startsWith('~/') ? resolve(homedir(), path.slice(2)) : path
  } catch {
    return null
  }
}

// 클릭했을 때만 위치를 확인한다. 앱·명령 파일도 실행하지 않고 Finder에서 선택한다.
export async function revealFileLink(dir: string, ref: string, confirm: (path: string) => Promise<boolean>, reveal: (path: string) => void): Promise<RevealResult> {
  const path = linkPath(ref)
  if (!path) return 'invalid'
  try {
    const root = await realpath(dir)
    const wanted = resolve(root, path)
    const target = await realpath(wanted).catch(async error => {
      // 편집기에서 복사한 파일명:줄:열 표기는 실제 이름을 먼저 찾고 나서 처리한다.
      const bare = wanted.replace(/:\d+(?::\d+)?$/, '')
      if (bare === wanted || error.code !== 'ENOENT') throw error
      return realpath(bare)
    })
    const info = await stat(target)
    if (!info.isFile() && !info.isDirectory()) return 'invalid'
    const rel = relative(root, target)
    if ((rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) && !await confirm(target)) return 'cancelled'
    if (await realpath(target) !== target) return 'missing'
    reveal(target)
    return 'shown'
  } catch (error) {
    return error instanceof Error && 'code' in error && ['ENOENT', 'ENOTDIR'].includes(String(error.code)) ? 'missing' : 'failed'
  }
}
