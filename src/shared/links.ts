// 새 창은 웹 주소만 기본 브라우저로 넘긴다. 파일 링크는 별도 세션 검증을 거친다.
const unsafe = /[\u0000-\u001f\u007f\\]/

export function isSafeExternalUrl(url: string): boolean {
  if (!/^https?:\/\/[^/\s]/i.test(url) || unsafe.test(url)) return false
  try {
    const { protocol, hostname, username, password } = new URL(url)
    return (protocol === 'http:' || protocol === 'https:') && !!hostname && !username && !password
  } catch {
    return false
  }
}

export function isLocalLink(ref: string): boolean {
  if (!ref || ref.length > 4096 || unsafe.test(ref) || ref.trim() !== ref) return false
  if (/^file:/i.test(ref)) return /^file:\/\/\/(?!\/)/i.test(ref)
  if (ref.startsWith('//') || /^[?#]/.test(ref)) return false
  // README.md:20:5 형식의 줄 번호는 URL 스킴이 아니다.
  return !/^[a-z][\w+.-]*:/i.test(ref) || /^[\w.-]+\.[\w-]+:\d+(?::\d+)?$/.test(ref)
}

export type RevealResult = 'shown' | 'cancelled' | 'missing' | 'invalid' | 'failed'

// 일부 ACP 에이전트는 글 대신 리소스 블록으로 링크를 보낸다. 이름과 주소를
// 마크다운으로 해석해 본문이나 다른 링크가 생기지 않도록 각각 이스케이프한다.
export function resourceLink(block: unknown): string | null {
  if (!block || typeof block !== 'object' || !('type' in block)) return null
  const item = block.type === 'resource_link' ? block : block.type === 'resource' && 'resource' in block ? block.resource : null
  if (!item || typeof item !== 'object' || !('uri' in item) || typeof item.uri !== 'string') return null
  const uri = item.uri
  if (!isSafeExternalUrl(uri) && !isLocalLink(uri)) return null
  const name = 'name' in item && typeof item.name === 'string' ? item.name.trim() : ''
  const label = (name || uri).replace(/[\r\n]+/g, ' ').replace(/[\\[\]<>*_\x60~&]/g, '\\$&')
  return '[' + label + '](<' + uri.replaceAll('&', '&amp;').replaceAll('<', '%3C').replaceAll('>', '%3E') + '>)'
}
