import { isSafeExternalUrl } from '../../shared/links'
import { isPicturePath, pictureDataUrl, type PreviewReply } from '../../shared/pictures'

export type Source =
  | { type: 'inline' | 'local'; ref: string; name: string }
  | { type: 'remote'; ref: string; name: string; host: string }

function displayName(value: string) {
  try { return decodeURIComponent(value) } catch { return value }
}

export function pictureSource(src: string): Source | null {
  if (!src || /[\u0000-\u001f\u007f]/.test(src)) return null
  if (src.startsWith('data:')) {
    const ref = pictureDataUrl(src)
    return ref ? { type: 'inline', ref, name: '첨부 이미지' } : null
  }
  if (src.length > (/^https:\/\//i.test(src) ? 8192 : 4096) || src.startsWith('//') || src.includes('\\')) return null
  if (/^attachment:[0-9a-f-]{36}$/.test(src)) return { type: 'local', ref: src, name: '첨부 이미지' }
  try {
    if (/^https?:\/\//i.test(src)) {
      if (!isSafeExternalUrl(src)) return null
      const url = new URL(src)
      return { type: 'remote', ref: url.href, name: displayName(url.pathname.split('/').pop() || '이미지'), host: url.host }
    }
    if (!isPicturePath(src) || (/^[a-z][\w+.-]*:/i.test(src) && !/^file:\/\/\//i.test(src))) return null
    const bare = src.split(/[?#]/, 1)[0]
    const path = isPicturePath(bare) ? bare : src
    const name = displayName(path.split('/').pop() ?? '')
    return { type: 'local', ref: /^file:/i.test(path) ? path : displayName(path), name }
  } catch { return null }
}

// 여러 문서를 한 번에 읽은 경우 실제로 표시할 수 있는 첫 경로를 원본 열기에도 사용한다.
// 프로젝트 밖 경로는 자동으로 열지 않고, 다른 후보가 없을 때만 기존 확인 단추로 돌려준다.
export async function localPreview(ref: string, fallbacks: string[] | undefined,
  read: (path: string) => Promise<PreviewReply>, cancelled: () => boolean) {
  const first = await read(ref)
  const attachment = ref.startsWith('attachment:')
  if (!fallbacks?.length || 'data' in first || (first.problem !== 'missing' && first.problem !== 'outside' &&
      !(attachment && (first.problem === 'expired' || first.problem === 'format')))) return { ref, reply: first }
  let candidate = { ref, reply: first }
  for (const path of fallbacks) {
    if (cancelled()) break
    const source = pictureSource(path)
    if (source?.type !== 'local' || source.ref === ref || source.ref.startsWith('attachment:')) continue
    const reply = await read(source.ref)
    if ('data' in reply || (reply.problem !== 'missing' && reply.problem !== 'outside')) return { ref: source.ref, reply }
    if (reply.problem === 'outside' && candidate.reply.problem !== 'outside') candidate = { ref: source.ref, reply }
  }
  return candidate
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
    for (const match of line.matchAll(/(?:^|\s)((?:file:\/\/\/|\.{0,2}\/)[^\s\x60<>()\[\]]+?\.(?:png|jpe?g|webp|gif|avif|tiff?))(?=[.,!?\s]|$)/gi)) add(match[1])
    if (paths.size >= 12) break
  }
  return [...paths].slice(0, 12)
}
