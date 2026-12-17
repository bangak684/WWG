import { isPicturePath, pictureDataUrl } from '../../shared/pictures'

export type Source =
  | { type: 'inline' | 'local'; ref: string; name: string }
  | { type: 'remote'; ref: string; name: string; host: string }

export function pictureSource(src: string): Source | null {
  if (!src || /[\u0000-\u001f\u007f]/.test(src)) return null
  if (src.startsWith('data:')) {
    const ref = pictureDataUrl(src)
    return ref ? { type: 'inline', ref, name: '첨부 이미지' } : null
  }
  if (src.length > 4096 || src.startsWith('//') || src.includes('\\')) return null
  if (/^attachment:[0-9a-f-]{36}$/.test(src)) return { type: 'local', ref: src, name: '첨부 이미지' }
  try {
    if (/^https?:\/\//i.test(src)) {
      const url = new URL(src)
      if (url.password || url.username) return null
      return { type: 'remote', ref: url.href, name: decodeURIComponent(url.pathname.split('/').pop() || '이미지'), host: url.host }
    }
    if (!isPicturePath(src) || (/^[a-z][\w+.-]*:/i.test(src) && !/^file:\/\/\//i.test(src))) return null
    const path = src.split(/[?#]/, 1)[0]
    const name = decodeURIComponent(path.split('/').pop() ?? '')
    return { type: 'local', ref: /^file:/i.test(path) ? path : decodeURIComponent(path), name }
  } catch { return null }
}

// 경로만 적힌 줄 및 문장에 삽입된 인라인 코드를 찾는다. 코드 예시·마크다운 링크는 다시 읽지 않는다.
export function writtenPictures(text: string): string[] {
  const paths = new Set<string>()
  let fence = ''
  for (const line of text.split('\n')) {
    const marker = /^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker.startsWith(fence)) fence = ''
      continue
    }
    if (fence || /^ {4}/.test(line) || line.length > 8192) continue
    const plain = line.trim().replace(/^[-*+] +/, '')
    const add = (path: string) => {
      if (isPicturePath(path) && pictureSource(path)?.type === 'local') paths.add(path)
    }
    if (!/[<>[\]()\x60]/.test(plain) && (/^(?:\.{0,2}\/|file:\/\/\/)/.test(plain) || !/\s/.test(plain))) add(plain)
    for (const match of line.matchAll(/\x60([^\x60\n]+)\x60/g)) add(match[1])
    for (const match of line.matchAll(/(?:^|\s)((?:file:\/\/\/|\.{0,2}\/)[^\s\x60<>()\[\]]+?\.(?:png|jpe?g|webp|gif))(?=[.,!?\s]|$)/gi)) add(match[1])
    if (paths.size >= 12) break
  }
  return [...paths].slice(0, 12)
}
