import { IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_IMAGE_BASE64, validImageBase64 } from './attachments'

export const PREVIEW_LIMIT = MAX_IMAGE_BYTES
export const BROKEN_PICTURE = 'unavailable:picture'
export type PreviewReply = { data: string; originalSize?: { width: number; height: number }; archived?: boolean } | { problem: 'pixels' | 'outside' | 'missing' | 'large' | 'format' | 'expired' }
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const extension = /\.(?:png|jpe?g|gif|webp|avif|tiff?)$/i
export const isPicturePath = (path: string) => extension.test(path.split(/[?#]/, 1)[0]) ||
  (!/^[a-z][\w+.-]*:/i.test(path) && extension.test(path))

export function inlinePicture(media: unknown, data: unknown): string | null {
  if (typeof media !== 'string' || !IMAGE_TYPES.includes(media) || typeof data !== 'string' || !validImageBase64(data)) return null
  return 'data:' + media + ';base64,' + data
}

export function pictureDataUrl(value: string): string | null {
  if (value.length > MAX_IMAGE_BASE64 + 48) return null
  const header = /^data:(image\/[a-z]+);base64,/.exec(value)
  return header ? inlinePicture(header[1], value.slice(header[0].length)) : null
}

// Claude·MCP·ACP의 이미지 블록. 다른 종류의 자료와 손상된 이미지를 구별한다.
export function pictureOf(block: unknown): string | null {
  if (!isObject(block)) return null
  if (block.type === 'resource_link' || block.type === 'resource') {
    const resource = block.type === 'resource_link' ? block : block.resource
    if (!isObject(resource)) return null
    const mime = resource.mimeType
    if (typeof mime === 'string' && IMAGE_TYPES.includes(mime) && typeof resource.blob === 'string') {
      return inlinePicture(mime, resource.blob) ?? BROKEN_PICTURE
    }
    return typeof resource.uri === 'string' && (isPicturePath(resource.uri) ||
      (typeof mime === 'string' && mime.startsWith('image/') && /^https:\/\//i.test(resource.uri))) ? resource.uri : null
  }
  if (block.type !== 'image') return null
  const s = isObject(block.source) ? block.source : block
  if (s.type === 'url' && typeof s.url === 'string') {
    if (s.url.startsWith('data:')) return pictureDataUrl(s.url) ?? BROKEN_PICTURE
    return s.url
  }
  // 일부 도구는 image 블록에서 바이너리 대신 파일 참조만 보낸다.
  if (s.data == null) {
    const file = s.path ?? s.file_path ?? s.filePath ?? s.uri ?? s.url
    if (typeof file === 'string' && (isPicturePath(file) || /^https:\/\//i.test(file))) return file
  }
  return inlinePicture(s.media_type ?? s.mimeType, s.data) ?? BROKEN_PICTURE
}
